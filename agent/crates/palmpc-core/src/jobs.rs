//! In-memory background copy/move/delete jobs.

use std::collections::HashMap;
use std::fmt;
use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

use rustix::fs::{fchmod, futimens, FileType, Mode, OFlags, Timespec, Timestamps, UTIME_OMIT};
use serde::{Deserialize, Serialize};

use crate::confined::{io_err, is_denied, Root};
use crate::fsops::{
    copy_file_between, delete, hash_file, remove_tree, resolve_destination, stat, ConflictPolicy,
    Entry,
};
use crate::path::{PathError, SafeName, SafeRel};
use crate::roots::RootMap;
use crate::upload::random_id;

const MAX_ITEMS: usize = 1000;
const MAX_RETAINED_JOBS: usize = 100;
const MAX_ACTIVE_JOBS: usize = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum JobOp {
    Copy,
    Move,
    Delete,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum JobState {
    Queued,
    Running,
    Done,
    Failed,
    Cancelled,
}

impl JobState {
    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Done | Self::Failed | Self::Cancelled)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ItemState {
    Pending,
    Running,
    Done,
    Failed,
    Skipped,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Expect {
    pub size: u64,
    pub mtime_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobItemSpec {
    pub path: String,
    #[serde(default)]
    pub expect: Option<Expect>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateJob {
    pub op: JobOp,
    pub root: String,
    pub items: Vec<JobItemSpec>,
    #[serde(default)]
    pub dest_root: Option<String>,
    #[serde(default)]
    pub dest_dir: Option<String>,
    #[serde(default)]
    pub conflict: ConflictPolicy,
    #[serde(default)]
    pub permanent: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobItemError {
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobItem {
    pub path: String,
    pub state: ItemState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<JobItemError>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobProgress {
    pub files_total: u64,
    pub files_done: u64,
    pub bytes_total: u64,
    pub bytes_done: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Job {
    pub job_id: String,
    pub op: JobOp,
    pub state: JobState,
    pub created_ms: i64,
    pub started_ms: Option<i64>,
    pub finished_ms: Option<i64>,
    pub progress: JobProgress,
    pub items: Vec<JobItem>,
}

#[derive(Debug)]
pub enum JobError {
    Invalid(String),
    Forbidden,
    ReadOnlyRoot,
    NotFound,
    Exists,
    Conflict(String),
    TooManyItems,
    TooManyJobs,
}

impl fmt::Display for JobError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            JobError::Invalid(message) => write!(f, "{message}"),
            JobError::Forbidden => f.write_str("path is forbidden"),
            JobError::ReadOnlyRoot => f.write_str("root is read-only"),
            JobError::NotFound => f.write_str("source or destination not found"),
            JobError::Exists => f.write_str("destination exists"),
            JobError::Conflict(message) => write!(f, "{message}"),
            JobError::TooManyItems => f.write_str("too many items"),
            JobError::TooManyJobs => f.write_str("too many active jobs"),
        }
    }
}

impl std::error::Error for JobError {}

#[derive(Debug, Clone)]
struct Failure {
    code: &'static str,
    message: String,
}

impl Failure {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl From<PathError> for Failure {
    fn from(err: PathError) -> Self {
        Self::new("invalid_request", err.to_string())
    }
}

impl From<io::Error> for Failure {
    fn from(err: io::Error) -> Self {
        let code = match err.kind() {
            io::ErrorKind::NotFound => "not_found",
            io::ErrorKind::PermissionDenied => "forbidden_path",
            io::ErrorKind::AlreadyExists => "exists",
            io::ErrorKind::IsADirectory => "conflict",
            io::ErrorKind::InvalidInput => "invalid_request",
            _ => "internal",
        };
        let message = match code {
            "not_found" => "source or destination missing",
            "forbidden_path" => "path is forbidden",
            "exists" => "destination exists",
            "conflict" => "incompatible destination",
            "invalid_request" => "invalid path or request",
            _ => "operation failed",
        };
        Self::new(code, message)
    }
}

#[derive(Clone)]
struct JobSpec {
    op: JobOp,
    root: String,
    device_id: String,
    items: Vec<JobItemSpec>,
    dest_root: Option<String>,
    dest_dir: Option<String>,
    conflict: ConflictPolicy,
    permanent: bool,
}

struct JobRecord {
    job: Job,
    device_id: String,
    cancel: Arc<AtomicBool>,
}

pub struct JobManager {
    roots: RootMap,
    jobs: Mutex<HashMap<String, Arc<Mutex<JobRecord>>>>,
}

impl JobManager {
    pub fn new(roots: RootMap) -> Self {
        Self {
            roots,
            jobs: Mutex::new(HashMap::new()),
        }
    }

    pub fn create(&self, device_id: &str, request: CreateJob) -> Result<Job, JobError> {
        let spec = self.validate(device_id, request)?;
        let job_id = random_id();
        let now = now_ms();
        let job = Job {
            job_id: job_id.clone(),
            op: spec.op,
            state: JobState::Queued,
            created_ms: now,
            started_ms: None,
            finished_ms: None,
            progress: JobProgress {
                files_total: spec.items.len() as u64,
                files_done: 0,
                bytes_total: self.total_bytes(&spec),
                bytes_done: 0,
            },
            items: spec
                .items
                .iter()
                .map(|item| JobItem {
                    path: item.path.clone(),
                    state: ItemState::Pending,
                    error: None,
                })
                .collect(),
        };
        let record = Arc::new(Mutex::new(JobRecord {
            job: job.clone(),
            device_id: device_id.to_owned(),
            cancel: Arc::new(AtomicBool::new(false)),
        }));
        {
            let mut jobs = self.jobs.lock().expect("job lock");
            let active = jobs
                .values()
                .filter(|record| {
                    let record = record.lock().expect("job record");
                    record.device_id == device_id && !record.job.state.is_terminal()
                })
                .count();
            if active >= MAX_ACTIVE_JOBS {
                return Err(JobError::TooManyJobs);
            }
            jobs.insert(job_id.clone(), record.clone());
            self.evict_locked(&mut jobs, device_id);
        }
        let roots = self.roots.clone();
        thread::spawn(move || run_job(record, roots, spec));
        Ok(job)
    }

    pub fn has_active(&self) -> bool {
        self.jobs
            .lock()
            .expect("job lock")
            .values()
            .any(|record| !record.lock().expect("job record").job.state.is_terminal())
    }

    pub fn get(&self, device_id: &str, job_id: &str) -> Option<Job> {
        let jobs = self.jobs.lock().expect("job lock");
        let record = jobs.get(job_id)?;
        let record = record.lock().expect("job record");
        if record.device_id != device_id {
            return None;
        }
        Some(record.job.clone())
    }

    pub fn cancel(&self, device_id: &str, job_id: &str) -> Option<Job> {
        let jobs = self.jobs.lock().expect("job lock");
        let record = jobs.get(job_id)?;
        let record = record.lock().expect("job record");
        if record.device_id != device_id {
            return None;
        }
        if !record.job.state.is_terminal() {
            record.cancel.store(true, Ordering::SeqCst);
        }
        Some(record.job.clone())
    }

    fn validate(&self, _device_id: &str, request: CreateJob) -> Result<JobSpec, JobError> {
        if request.items.is_empty() || request.items.len() > MAX_ITEMS {
            return Err(JobError::TooManyItems);
        }
        let root = self.roots.get(&request.root).ok_or(JobError::NotFound)?;
        let mut seen = std::collections::HashSet::new();
        let mut total_bytes = 0u64;
        for item in &request.items {
            let rel =
                SafeRel::parse(&item.path).map_err(|err| JobError::Invalid(err.to_string()))?;
            if rel.is_root() {
                return Err(JobError::Invalid("cannot operate on the root".into()));
            }
            if !seen.insert(rel.as_str().to_owned()) {
                return Err(JobError::Invalid("duplicate item path".into()));
            }
            if is_denied(&rel) {
                return Err(JobError::Forbidden);
            }
            let stat = root.root.stat(&rel).map_err(|err| match err.kind() {
                io::ErrorKind::NotFound => JobError::NotFound,
                _ => JobError::Invalid(err.to_string()),
            })?;
            total_bytes = total_bytes.saturating_add(u64::try_from(stat.st_size).unwrap_or(0));
        }
        match request.op {
            JobOp::Delete => {
                if !root.writable {
                    return Err(JobError::ReadOnlyRoot);
                }
                if request.dest_root.is_some() || request.dest_dir.is_some() {
                    return Err(JobError::Invalid(
                        "delete must not include destination".into(),
                    ));
                }
            }
            JobOp::Copy | JobOp::Move => {
                if request.permanent {
                    return Err(JobError::Invalid(
                        "permanent is only valid for delete".into(),
                    ));
                }
                let dest_root_id = request
                    .dest_root
                    .clone()
                    .unwrap_or_else(|| request.root.clone());
                let dest = self.roots.get(&dest_root_id).ok_or(JobError::NotFound)?;
                if !dest.writable {
                    return Err(JobError::ReadOnlyRoot);
                }
                let dest_dir = SafeRel::parse(request.dest_dir.as_deref().unwrap_or(""))
                    .map_err(|err| JobError::Invalid(err.to_string()))?;
                match dest.root.stat(&dest_dir) {
                    Ok(stat) if FileType::from_raw_mode(stat.st_mode) == FileType::Directory => {}
                    Ok(_) => {
                        return Err(JobError::Invalid("destination is not a directory".into()))
                    }
                    Err(err) if err.kind() == io::ErrorKind::NotFound => {
                        return Err(JobError::NotFound)
                    }
                    Err(err) => return Err(JobError::Invalid(err.to_string())),
                }
                for item in &request.items {
                    let rel = SafeRel::parse(&item.path)
                        .map_err(|err| JobError::Invalid(err.to_string()))?;
                    let name = SafeName::parse(rel.file_name().unwrap_or(""))
                        .map_err(|err| JobError::Invalid(err.to_string()))?;
                    let target = dest_dir
                        .join_name(&name)
                        .map_err(|err| JobError::Invalid(err.to_string()))?;
                    if is_denied(&target) {
                        return Err(JobError::Forbidden);
                    }
                }
            }
        }
        let _ = total_bytes;
        Ok(JobSpec {
            op: request.op,
            root: request.root,
            device_id: _device_id.to_owned(),
            items: request.items,
            dest_root: request.dest_root,
            dest_dir: request.dest_dir,
            conflict: request.conflict,
            permanent: request.permanent,
        })
    }

    fn total_bytes(&self, spec: &JobSpec) -> u64 {
        let Some(root) = self.roots.get(&spec.root) else {
            return 0;
        };
        spec.items
            .iter()
            .filter_map(|item| SafeRel::parse(&item.path).ok())
            .filter_map(|rel| root.root.stat(&rel).ok())
            .map(|stat| u64::try_from(stat.st_size).unwrap_or(0))
            .sum()
    }

    fn evict_locked(&self, jobs: &mut HashMap<String, Arc<Mutex<JobRecord>>>, device_id: &str) {
        let mut terminal: Vec<(i64, String)> = jobs
            .iter()
            .filter_map(|(id, record)| {
                let record = record.lock().expect("job record");
                if record.device_id == device_id && record.job.state.is_terminal() {
                    Some((record.job.created_ms, id.clone()))
                } else {
                    None
                }
            })
            .collect();
        if terminal.len() <= MAX_RETAINED_JOBS {
            return;
        }
        terminal.sort();
        let remove_count = terminal.len() - MAX_RETAINED_JOBS;
        for (_, id) in terminal.into_iter().take(remove_count) {
            jobs.remove(&id);
        }
    }
}

fn run_job(record: Arc<Mutex<JobRecord>>, roots: RootMap, spec: JobSpec) {
    {
        let mut record = record.lock().expect("job record");
        record.job.state = JobState::Running;
        record.job.started_ms = Some(now_ms());
    }
    let cancel = {
        let record = record.lock().expect("job record");
        record.cancel.clone()
    };
    for index in 0..spec.items.len() {
        if cancel.load(Ordering::SeqCst) {
            mark_item(&record, index, ItemState::Skipped, None);
            continue;
        }
        mark_item(&record, index, ItemState::Running, None);
        let result = execute_item(&roots, &spec, &spec.items[index]);
        match result {
            Ok(bytes) => {
                mark_item(&record, index, ItemState::Done, None);
                let mut record = record.lock().expect("job record");
                record.job.progress.files_done += 1;
                record.job.progress.bytes_done =
                    record.job.progress.bytes_done.saturating_add(bytes);
            }
            Err(failure) => {
                let error = JobItemError {
                    code: failure.code.to_owned(),
                    message: failure.message,
                };
                mark_item(&record, index, ItemState::Failed, Some(error));
            }
        }
    }
    let cancelled = cancel.load(Ordering::SeqCst);
    let mut record = record.lock().expect("job record");
    if cancelled {
        for item in &mut record.job.items {
            if matches!(item.state, ItemState::Pending | ItemState::Running) {
                item.state = ItemState::Skipped;
            }
        }
        record.job.state = JobState::Cancelled;
    } else if record
        .job
        .items
        .iter()
        .any(|item| item.state == ItemState::Failed)
    {
        record.job.state = JobState::Failed;
    } else {
        record.job.state = JobState::Done;
    }
    record.job.finished_ms = Some(now_ms());
}

fn mark_item(
    record: &Arc<Mutex<JobRecord>>,
    index: usize,
    state: ItemState,
    error: Option<JobItemError>,
) {
    let mut record = record.lock().expect("job record");
    if let Some(item) = record.job.items.get_mut(index) {
        item.state = state;
        item.error = error;
    }
}

fn execute_item(roots: &RootMap, spec: &JobSpec, item: &JobItemSpec) -> Result<u64, Failure> {
    let src_root = roots
        .get(&spec.root)
        .ok_or_else(|| Failure::new("not_found", "root missing"))?;
    let src = SafeRel::parse(&item.path).map_err(Failure::from)?;
    if src.is_root() {
        return Err(Failure::new(
            "invalid_request",
            "cannot operate on the root",
        ));
    }
    if is_denied(&src) {
        return Err(Failure::new("forbidden_path", "path is forbidden"));
    }
    let src_stat = src_root.root.stat(&src).map_err(Failure::from)?;
    if let Some(expect) = &item.expect {
        let size = u64::try_from(src_stat.st_size).unwrap_or(0);
        let mtime_ms =
            src_stat.st_mtime.saturating_mul(1000) + (src_stat.st_mtime_nsec / 1_000_000) as i64;
        if size != expect.size || mtime_ms != expect.mtime_ms {
            return Err(Failure::new("conflict", "source changed"));
        }
    }
    match spec.op {
        JobOp::Delete => {
            if !src_root.writable {
                return Err(Failure::new("readonly_root", "root is read-only"));
            }
            delete(
                &src_root.root,
                &spec.root,
                &src,
                spec.permanent,
                &spec.device_id,
            )
            .map_err(Failure::from)?;
            Ok(u64::try_from(src_stat.st_size).unwrap_or(0))
        }
        JobOp::Copy | JobOp::Move => {
            let dest_root_id = spec.dest_root.as_deref().unwrap_or(&spec.root);
            let dst_root = roots
                .get(dest_root_id)
                .ok_or_else(|| Failure::new("not_found", "destination root missing"))?;
            if !dst_root.writable {
                return Err(Failure::new("readonly_root", "root is read-only"));
            }
            let dest_dir =
                SafeRel::parse(spec.dest_dir.as_deref().unwrap_or("")).map_err(Failure::from)?;
            let report = copy_item(
                &src_root.root,
                &src,
                &dst_root.root,
                &dest_dir,
                spec.conflict,
            )?;
            if spec.op == JobOp::Move {
                verify_and_remove(&src_root.root, &src, &dst_root.root, &report)?;
            }
            Ok(report.bytes)
        }
    }
}

struct CopyReport {
    entry: Entry,
    dest: SafeRel,
    files: Vec<(SafeRel, SafeRel)>,
    bytes: u64,
}

fn copy_item(
    src_root: &Root,
    src: &SafeRel,
    dst_root: &Root,
    dest_dir: &SafeRel,
    policy: ConflictPolicy,
) -> Result<CopyReport, Failure> {
    let src_stat = src_root.stat(src).map_err(Failure::from)?;
    let kind = FileType::from_raw_mode(src_stat.st_mode);
    let base = SafeName::parse(src.file_name().unwrap_or("")).map_err(Failure::from)?;
    let (dest, no_replace) =
        resolve_destination(dst_root, dest_dir, &base, policy).map_err(Failure::from)?;
    if is_denied(&dest) {
        return Err(Failure::new("forbidden_path", "path is forbidden"));
    }
    if std::ptr::eq(src_root, dst_root) && (dest == *src || is_descendant(src, &dest)) {
        return Err(Failure::new("conflict", "destination is inside the source"));
    }
    match kind {
        FileType::RegularFile => {
            let entry = copy_file_between(src_root, src, dst_root, dest_dir, policy)
                .map_err(Failure::from)?;
            let dest = SafeRel::parse(&entry.path).map_err(Failure::from)?;
            apply_meta(dst_root, &dest, &src_stat, kind)?;
            Ok(CopyReport {
                entry,
                dest: dest.clone(),
                files: vec![(src.clone(), dest)],
                bytes: u64::try_from(src_stat.st_size).unwrap_or(0),
            })
        }
        FileType::Directory => {
            if !no_replace {
                match dst_root.stat(&dest) {
                    Ok(stat) if FileType::from_raw_mode(stat.st_mode) == FileType::Directory => {
                        return Err(Failure::new(
                            "conflict",
                            "refusing to overwrite a directory",
                        ))
                    }
                    Ok(_) => {
                        dst_root.unlink_file(&dest).map_err(Failure::from)?;
                    }
                    Err(err) if err.kind() == io::ErrorKind::NotFound => {}
                    Err(err) => return Err(Failure::from(err)),
                }
            }
            dst_root
                .mkdir_mode(&dest, src_stat.st_mode & 0o7777)
                .map_err(Failure::from)?;
            let mut report = CopyReport {
                entry: stat(dst_root, &dest).map_err(Failure::from)?,
                dest: dest.clone(),
                files: Vec::new(),
                bytes: 0,
            };
            if let Err(err) = copy_into_dir(src_root, src, dst_root, &dest, &mut report) {
                let _ = remove_tree(dst_root, &dest);
                return Err(err);
            }
            apply_meta(dst_root, &dest, &src_stat, kind)?;
            dst_root.sync_dir(dest_dir).map_err(Failure::from)?;
            report.entry = stat(dst_root, &dest).map_err(Failure::from)?;
            Ok(report)
        }
        FileType::Symlink => {
            if !no_replace {
                match dst_root.stat(&dest) {
                    Ok(stat) if FileType::from_raw_mode(stat.st_mode) == FileType::Directory => {
                        return Err(Failure::new(
                            "conflict",
                            "refusing to overwrite a directory",
                        ))
                    }
                    Ok(_) => {
                        dst_root.unlink_file(&dest).map_err(Failure::from)?;
                    }
                    Err(err) if err.kind() == io::ErrorKind::NotFound => {}
                    Err(err) => return Err(Failure::from(err)),
                }
            }
            let target = src_root.read_link(src).map_err(Failure::from)?;
            dst_root
                .symlink(Path::new(&target), &dest)
                .map_err(Failure::from)?;
            Ok(CopyReport {
                entry: stat(dst_root, &dest).map_err(Failure::from)?,
                dest,
                files: Vec::new(),
                bytes: 0,
            })
        }
        _ => Err(Failure::new("invalid_request", "unsupported file type")),
    }
}

fn copy_into_dir(
    src_root: &Root,
    src: &SafeRel,
    dst_root: &Root,
    dest: &SafeRel,
    report: &mut CopyReport,
) -> Result<(), Failure> {
    for entry in src_root.read_dir(src).map_err(Failure::from)? {
        let Some(name) = entry.name_str() else {
            continue;
        };
        let name = SafeName::parse(name).map_err(Failure::from)?;
        let child_src = src.join_name(&name).map_err(Failure::from)?;
        if is_denied(&child_src) {
            continue;
        }
        let child_stat = src_root.stat(&child_src).map_err(Failure::from)?;
        let kind = FileType::from_raw_mode(child_stat.st_mode);
        let child_dest = dest.join_name(&name).map_err(Failure::from)?;
        match kind {
            FileType::Directory => {
                dst_root
                    .mkdir_mode(&child_dest, child_stat.st_mode & 0o7777)
                    .map_err(Failure::from)?;
                copy_into_dir(src_root, &child_src, dst_root, &child_dest, report)?;
                apply_meta(dst_root, &child_dest, &child_stat, kind)?;
            }
            FileType::RegularFile => {
                let entry =
                    copy_file_between(src_root, &child_src, dst_root, dest, ConflictPolicy::Reject)
                        .map_err(Failure::from)?;
                let child_dest = SafeRel::parse(&entry.path).map_err(Failure::from)?;
                apply_meta(dst_root, &child_dest, &child_stat, kind)?;
                report.bytes = report
                    .bytes
                    .saturating_add(u64::try_from(child_stat.st_size).unwrap_or(0));
                report.files.push((child_src, child_dest));
            }
            FileType::Symlink => {
                let target = src_root.read_link(&child_src).map_err(Failure::from)?;
                dst_root
                    .symlink(Path::new(&target), &child_dest)
                    .map_err(Failure::from)?;
            }
            _ => {}
        }
    }
    Ok(())
}

fn verify_and_remove(
    src_root: &Root,
    src: &SafeRel,
    dst_root: &Root,
    report: &CopyReport,
) -> Result<(), Failure> {
    for (source, dest) in &report.files {
        let source_hash = hash_file(src_root, source).map_err(Failure::from)?;
        let dest_hash = hash_file(dst_root, dest).map_err(Failure::from)?;
        if source_hash != dest_hash {
            remove_dest(dst_root, &report.dest);
            return Err(Failure::new("conflict", "copy verification failed"));
        }
    }
    let src_stat = src_root.stat(src).map_err(Failure::from)?;
    if FileType::from_raw_mode(src_stat.st_mode) == FileType::Directory {
        remove_tree(src_root, src).map_err(Failure::from)?;
    } else {
        src_root.unlink_file(src).map_err(Failure::from)?;
        if let Some(parent) = src.parent() {
            src_root.sync_dir(&parent).map_err(Failure::from)?;
        }
    }
    Ok(())
}

fn remove_dest(root: &Root, dest: &SafeRel) {
    match root.stat(dest) {
        Ok(stat) if FileType::from_raw_mode(stat.st_mode) == FileType::Directory => {
            let _ = remove_tree(root, dest);
        }
        Ok(_) => {
            let _ = root.unlink_file(dest);
        }
        Err(_) => {}
    }
}

fn apply_meta(
    root: &Root,
    rel: &SafeRel,
    stat: &rustix::fs::Stat,
    kind: FileType,
) -> Result<(), Failure> {
    let fd = if kind == FileType::Directory {
        root.open_dir(rel).map_err(Failure::from)?
    } else {
        root.open(rel, OFlags::WRONLY).map_err(Failure::from)?
    };
    fchmod(&fd, Mode::from_raw_mode(stat.st_mode & 0o7777)).map_err(io_err)?;
    let times = Timestamps {
        last_access: Timespec {
            tv_sec: 0,
            tv_nsec: UTIME_OMIT,
        },
        last_modification: Timespec {
            tv_sec: stat.st_mtime,
            tv_nsec: stat.st_mtime_nsec as _,
        },
    };
    futimens(&fd, &times).map_err(io_err)?;
    Ok(())
}

fn is_descendant(parent: &SafeRel, child: &SafeRel) -> bool {
    child
        .as_str()
        .strip_prefix(parent.as_str())
        .is_some_and(|rest| rest.starts_with('/'))
}

fn now_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| i64::try_from(duration.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::roots::RootHandle;
    use std::os::unix::fs::symlink;
    use std::time::{Duration, Instant};

    struct Fixture {
        root_dir: tempfile::TempDir,
        dest_dir: tempfile::TempDir,
        roots: RootMap,
    }

    impl Fixture {
        fn new() -> Self {
            let root_dir = tempfile::tempdir().unwrap();
            let dest_dir = tempfile::tempdir().unwrap();
            let mut roots = RootMap::new();
            roots.insert(
                "home".into(),
                RootHandle::new(Root::open_path(root_dir.path()).unwrap(), true),
            );
            roots.insert(
                "backup".into(),
                RootHandle::new(Root::open_path(dest_dir.path()).unwrap(), true),
            );
            Self {
                root_dir,
                dest_dir,
                roots,
            }
        }

        fn manager(&self) -> JobManager {
            JobManager::new(self.roots.clone())
        }
    }

    fn wait(manager: &JobManager, id: &str) -> Job {
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            let job = manager.get("device-a", id).unwrap();
            if job.state.is_terminal() {
                return job;
            }
            assert!(Instant::now() < deadline, "job did not finish: {job:?}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn copy_request(path: &str, dest_dir: &str) -> CreateJob {
        CreateJob {
            op: JobOp::Copy,
            root: "home".into(),
            items: vec![JobItemSpec {
                path: path.into(),
                expect: None,
            }],
            dest_root: Some("backup".into()),
            dest_dir: Some(dest_dir.into()),
            conflict: ConflictPolicy::Reject,
            permanent: false,
        }
    }

    #[test]
    fn copies_file_and_directory_recursively() {
        let fixture = Fixture::new();
        std::fs::write(fixture.root_dir.path().join("a.txt"), b"hello").unwrap();
        std::fs::create_dir(fixture.root_dir.path().join("dir")).unwrap();
        std::fs::write(fixture.root_dir.path().join("dir/b.txt"), b"world").unwrap();
        std::fs::create_dir(fixture.root_dir.path().join("dir/sub")).unwrap();
        std::fs::write(fixture.root_dir.path().join("dir/sub/c.txt"), b"!").unwrap();
        symlink("b.txt", fixture.root_dir.path().join("dir/link")).unwrap();
        let manager = fixture.manager();
        let job = manager.create("device-a", copy_request("dir", "")).unwrap();
        let job = wait(&manager, &job.job_id);
        assert_eq!(job.state, JobState::Done);
        assert_eq!(
            std::fs::read(fixture.dest_dir.path().join("dir/b.txt")).unwrap(),
            b"world"
        );
        assert_eq!(
            std::fs::read(fixture.dest_dir.path().join("dir/sub/c.txt")).unwrap(),
            b"!"
        );
        assert!(
            std::fs::symlink_metadata(fixture.dest_dir.path().join("dir/link"))
                .unwrap()
                .file_type()
                .is_symlink()
        );
    }

    #[test]
    fn deny_listed_descendants_are_skipped() {
        let fixture = Fixture::new();
        std::fs::create_dir(fixture.root_dir.path().join("dir")).unwrap();
        std::fs::write(fixture.root_dir.path().join("dir/ok"), b"ok").unwrap();
        std::fs::create_dir(fixture.root_dir.path().join("dir/.ssh")).unwrap();
        std::fs::write(fixture.root_dir.path().join("dir/.ssh/id"), b"secret").unwrap();
        let manager = fixture.manager();
        let job = manager.create("device-a", copy_request("dir", "")).unwrap();
        let job = wait(&manager, &job.job_id);
        assert_eq!(job.state, JobState::Done);
        assert!(fixture.dest_dir.path().join("dir/ok").exists());
        assert!(!fixture.dest_dir.path().join("dir/.ssh").exists());
    }

    #[test]
    fn moves_file_and_removes_source() {
        let fixture = Fixture::new();
        std::fs::write(fixture.root_dir.path().join("a.txt"), b"move me").unwrap();
        let manager = fixture.manager();
        let mut request = copy_request("a.txt", "");
        request.op = JobOp::Move;
        let job = manager.create("device-a", request).unwrap();
        let job = wait(&manager, &job.job_id);
        assert_eq!(job.state, JobState::Done);
        assert!(!fixture.root_dir.path().join("a.txt").exists());
        assert_eq!(
            std::fs::read(fixture.dest_dir.path().join("a.txt")).unwrap(),
            b"move me"
        );
    }

    #[test]
    fn delete_goes_to_trash() {
        let fixture = Fixture::new();
        std::fs::write(fixture.root_dir.path().join("a.txt"), b"trash me").unwrap();
        let manager = fixture.manager();
        let job = manager
            .create(
                "device-a",
                CreateJob {
                    op: JobOp::Delete,
                    root: "home".into(),
                    items: vec![JobItemSpec {
                        path: "a.txt".into(),
                        expect: None,
                    }],
                    dest_root: None,
                    dest_dir: None,
                    conflict: ConflictPolicy::Reject,
                    permanent: false,
                },
            )
            .unwrap();
        let job = wait(&manager, &job.job_id);
        assert_eq!(job.state, JobState::Done);
        assert!(!fixture.root_dir.path().join("a.txt").exists());
        let root = Root::open_path(fixture.root_dir.path()).unwrap();
        assert_eq!(crate::fsops::list_trash(&root).unwrap().len(), 1);
    }

    #[test]
    fn delete_on_read_only_root_is_rejected() {
        let fixture = Fixture::new();
        std::fs::write(fixture.root_dir.path().join("a.txt"), b"keep me").unwrap();
        let mut roots = RootMap::new();
        roots.insert(
            "home".into(),
            RootHandle::new(Root::open_path(fixture.root_dir.path()).unwrap(), false),
        );
        let manager = JobManager::new(roots);
        let request = CreateJob {
            op: JobOp::Delete,
            root: "home".into(),
            items: vec![JobItemSpec {
                path: "a.txt".into(),
                expect: None,
            }],
            dest_root: None,
            dest_dir: None,
            conflict: ConflictPolicy::Reject,
            permanent: false,
        };
        assert!(matches!(
            manager.create("device-a", request),
            Err(JobError::ReadOnlyRoot)
        ));
        assert!(fixture.root_dir.path().join("a.txt").exists());
    }

    #[test]
    fn expect_mismatch_fails_item_and_keeps_source() {
        let fixture = Fixture::new();
        std::fs::write(fixture.root_dir.path().join("a.txt"), b"abc").unwrap();
        let manager = fixture.manager();
        let mut request = copy_request("a.txt", "");
        request.items[0].expect = Some(Expect {
            size: 999,
            mtime_ms: 0,
        });
        let job = manager.create("device-a", request).unwrap();
        let job = wait(&manager, &job.job_id);
        assert_eq!(job.state, JobState::Failed);
        assert_eq!(job.items[0].state, ItemState::Failed);
        assert_eq!(job.items[0].error.as_ref().unwrap().code, "conflict");
        assert!(fixture.root_dir.path().join("a.txt").exists());
        assert!(!fixture.dest_dir.path().join("a.txt").exists());
    }

    #[test]
    fn rejects_root_and_deny_listed_sources_before_job() {
        let fixture = Fixture::new();
        std::fs::create_dir(fixture.root_dir.path().join(".ssh")).unwrap();
        let manager = fixture.manager();
        let mut request = copy_request(".ssh", "");
        assert!(matches!(
            manager.create("device-a", request.clone()),
            Err(JobError::Forbidden)
        ));
        request.items[0].path = String::new();
        assert!(matches!(
            manager.create("device-a", request),
            Err(JobError::Invalid(_))
        ));
    }
}
