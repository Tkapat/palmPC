//! Durable resumable upload sessions.
//!
//! Session metadata lives outside the roots in `state_dir`; bytes live in
//! `<root>/.palmpc/tmp/<id>.part`. An offset is acknowledged only after the
//! data is durable and the session file is atomically replaced.

use std::collections::HashMap;
use std::fmt;
use std::fs::{self as std_fs, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use base64::Engine;
use rustix::fs::{fstatvfs, fsync, futimens, Mode, OFlags, Timespec, Timestamps, UTIME_OMIT};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::confined::{io_err, is_denied, Root};
use crate::fsops::{resolve_destination, stat, ConflictPolicy, Entry};
use crate::path::{SafeName, SafeRel};
use crate::roots::RootMap;

pub const MIN_CHUNK_SIZE: u64 = 4 * 1024 * 1024;
pub const DEFAULT_CHUNK_SIZE: u64 = 8 * 1024 * 1024;
pub const MAX_CHUNK_SIZE: u64 = 32 * 1024 * 1024;
pub const MAX_ACTIVE_PER_DEVICE: usize = 4;
pub const IDLE_EXPIRY_MS: i64 = 24 * 60 * 60 * 1000;
pub const TOMBSTONE_MS: i64 = 24 * 60 * 60 * 1000;

const TMP_DIR: &str = ".palmpc/tmp";
static ID_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateUpload {
    pub root: String,
    pub dir: String,
    pub name: String,
    pub size: u64,
    #[serde(default)]
    pub mtime_ms: Option<i64>,
    #[serde(default)]
    pub conflict: ConflictPolicy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UploadState {
    Active,
    Completed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UploadSession {
    pub upload_id: String,
    pub device_id: String,
    pub root: String,
    pub dir: String,
    pub name: String,
    pub size: u64,
    pub offset: u64,
    pub chunk_size: u64,
    pub conflict: ConflictPolicy,
    pub mtime_ms: Option<i64>,
    pub state: UploadState,
    pub sha256: Option<String>,
    pub entry: Option<Entry>,
    pub created_ms: i64,
    pub updated_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UploadStatus {
    pub upload_id: String,
    pub offset: u64,
    pub size: u64,
    pub chunk_size: u64,
    pub state: UploadState,
}

#[derive(Debug, Clone)]
pub struct FinishOutcome {
    pub entry: Entry,
    pub repeated: bool,
}

#[derive(Debug)]
pub enum UploadError {
    Io(io::Error),
    Invalid(String),
    Forbidden,
    ReadOnlyRoot,
    NotFound,
    Exists,
    Conflict(String),
    OffsetMismatch { actual: u64 },
    ChecksumMismatch,
    NoSpace,
    TooManySessions,
}

impl fmt::Display for UploadError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            UploadError::Io(err) => write!(f, "{err}"),
            UploadError::Invalid(message) => write!(f, "{message}"),
            UploadError::Forbidden => f.write_str("path is forbidden"),
            UploadError::ReadOnlyRoot => f.write_str("root is read-only"),
            UploadError::NotFound => f.write_str("upload not found"),
            UploadError::Exists => f.write_str("destination exists"),
            UploadError::Conflict(message) => write!(f, "{message}"),
            UploadError::OffsetMismatch { actual } => write!(f, "offset mismatch: {actual}"),
            UploadError::ChecksumMismatch => f.write_str("checksum mismatch"),
            UploadError::NoSpace => f.write_str("insufficient space"),
            UploadError::TooManySessions => f.write_str("too many active uploads"),
        }
    }
}

impl std::error::Error for UploadError {}

impl From<io::Error> for UploadError {
    fn from(err: io::Error) -> Self {
        match err.kind() {
            io::ErrorKind::NotFound => UploadError::NotFound,
            io::ErrorKind::AlreadyExists => UploadError::Exists,
            io::ErrorKind::PermissionDenied => UploadError::Forbidden,
            _ => UploadError::Io(err),
        }
    }
}

pub struct UploadManager {
    state_dir: PathBuf,
    roots: RootMap,
    sessions: Mutex<HashMap<String, UploadSession>>,
}

impl UploadManager {
    pub fn new(state_dir: impl AsRef<Path>, roots: RootMap) -> io::Result<Self> {
        let state_dir = state_dir.as_ref().to_path_buf();
        std_fs::create_dir_all(&state_dir)?;
        std_fs::set_permissions(&state_dir, std_fs::Permissions::from_mode(0o700))?;
        let mut sessions = HashMap::new();
        for entry in std_fs::read_dir(&state_dir)? {
            let entry = entry?;
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            let Some(id) = name.strip_suffix(".json") else {
                continue;
            };
            if !valid_id(id) {
                continue;
            }
            let path = entry.path();
            let Ok(text) = std_fs::read_to_string(&path) else {
                continue;
            };
            match serde_json::from_str::<UploadSession>(&text) {
                Ok(session) if session.upload_id == id => {
                    sessions.insert(id.to_owned(), session);
                }
                _ => {
                    let _ = std_fs::remove_file(&path);
                }
            }
        }
        let manager = Self {
            state_dir,
            roots,
            sessions: Mutex::new(sessions),
        };
        manager.reconcile_all()?;
        Ok(manager)
    }

    pub fn create(
        &self,
        device_id: &str,
        request: CreateUpload,
    ) -> Result<UploadSession, UploadError> {
        let handle = self.roots.get(&request.root).ok_or(UploadError::NotFound)?;
        if !handle.writable {
            return Err(UploadError::ReadOnlyRoot);
        }
        let dir =
            SafeRel::parse(&request.dir).map_err(|err| UploadError::Invalid(err.to_string()))?;
        let name =
            SafeName::parse(&request.name).map_err(|err| UploadError::Invalid(err.to_string()))?;
        let target = dir
            .join_name(&name)
            .map_err(|err| UploadError::Invalid(err.to_string()))?;
        if is_denied(&target) {
            return Err(UploadError::Forbidden);
        }
        match handle.root.stat(&dir) {
            Ok(stat) if rustix::fs::FileType::from_raw_mode(stat.st_mode).is_dir() => {}
            Ok(_) => return Err(UploadError::Invalid("dir is not a directory".into())),
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Err(UploadError::NotFound),
            Err(err) => return Err(err.into()),
        }
        match handle.root.stat(&target) {
            Ok(stat) => match request.conflict {
                ConflictPolicy::Reject => return Err(UploadError::Exists),
                ConflictPolicy::Overwrite
                    if rustix::fs::FileType::from_raw_mode(stat.st_mode).is_dir() =>
                {
                    return Err(UploadError::Conflict(
                        "refusing to overwrite a directory".into(),
                    ));
                }
                _ => {}
            },
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => return Err(err.into()),
        }

        let vfs = fstatvfs(handle.root.as_fd()).map_err(io_err)?;
        let free = vfs.f_bavail.saturating_mul(vfs.f_frsize);
        if request.size > free.saturating_sub(DEFAULT_CHUNK_SIZE) {
            return Err(UploadError::NoSpace);
        }

        let now = now_ms();
        let mut sessions = self.sessions.lock().expect("upload lock");
        let expired: Vec<String> = sessions
            .iter()
            .filter(|(_, session)| expired(session, now))
            .map(|(id, _)| id.clone())
            .collect();
        for id in expired {
            if let Some(session) = sessions.remove(&id) {
                self.remove_files(&session);
            }
        }
        let active = sessions
            .values()
            .filter(|session| {
                session.device_id == device_id && session.state == UploadState::Active
            })
            .count();
        if active >= MAX_ACTIVE_PER_DEVICE {
            return Err(UploadError::TooManySessions);
        }

        let tmp = SafeRel::parse(TMP_DIR).expect("constant path");
        handle.root.mkdir_all_internal(&tmp)?;
        let upload_id = random_id();
        let temp = temp_rel(&upload_id).expect("generated id is safe");
        let fd = handle.root.open_internal_with_mode(
            temp.as_str(),
            OFlags::CREATE | OFlags::EXCL | OFlags::WRONLY,
            Mode::from_raw_mode(0o600),
        )?;
        drop(fd);
        let session = UploadSession {
            upload_id: upload_id.clone(),
            device_id: device_id.to_owned(),
            root: request.root,
            dir: request.dir,
            name: request.name,
            size: request.size,
            offset: 0,
            chunk_size: DEFAULT_CHUNK_SIZE,
            conflict: request.conflict,
            mtime_ms: request.mtime_ms,
            state: UploadState::Active,
            sha256: None,
            entry: None,
            created_ms: now,
            updated_ms: now,
        };
        if let Err(err) = self.write_state(&session) {
            let _ = handle.root.unlink_internal(&temp);
            return Err(err.into());
        }
        sessions.insert(upload_id, session.clone());
        Ok(session)
    }

    pub fn head(&self, device_id: &str, upload_id: &str) -> Result<UploadSession, UploadError> {
        if !valid_id(upload_id) {
            return Err(UploadError::NotFound);
        }
        let now = now_ms();
        let mut sessions = self.sessions.lock().expect("upload lock");
        let session = sessions
            .get(upload_id)
            .cloned()
            .ok_or(UploadError::NotFound)?;
        if session.device_id != device_id {
            return Err(UploadError::NotFound);
        }
        if expired(&session, now) {
            sessions.remove(upload_id);
            self.remove_files(&session);
            return Err(UploadError::NotFound);
        }
        Ok(session)
    }

    pub fn append(
        &self,
        device_id: &str,
        upload_id: &str,
        offset: u64,
        data: &[u8],
    ) -> Result<u64, UploadError> {
        if !valid_id(upload_id) {
            return Err(UploadError::NotFound);
        }
        let now = now_ms();
        let mut sessions = self.sessions.lock().expect("upload lock");
        let mut session = sessions
            .get(upload_id)
            .cloned()
            .ok_or(UploadError::NotFound)?;
        if session.device_id != device_id {
            return Err(UploadError::NotFound);
        }
        if expired(&session, now) {
            sessions.remove(upload_id);
            self.remove_files(&session);
            return Err(UploadError::NotFound);
        }
        if session.state != UploadState::Active {
            return Err(UploadError::Conflict("upload is already complete".into()));
        }
        if offset != session.offset {
            return Err(UploadError::OffsetMismatch {
                actual: session.offset,
            });
        }
        if data.is_empty() || data.len() as u64 > session.chunk_size {
            return Err(UploadError::Invalid("invalid chunk size".into()));
        }
        let end = session
            .offset
            .checked_add(data.len() as u64)
            .ok_or_else(|| UploadError::Invalid("upload offset overflow".into()))?;
        if end > session.size {
            return Err(UploadError::Invalid("chunk exceeds declared size".into()));
        }
        let handle = self.roots.get(&session.root).ok_or(UploadError::NotFound)?;
        let temp = temp_rel(upload_id).expect("validated id");
        let fd = handle.root.open_internal(temp.as_str(), OFlags::WRONLY)?;
        let mut file = File::from(fd);
        file.seek(SeekFrom::Start(offset))?;
        file.write_all(data)?;
        file.sync_data()?;
        drop(file);

        session.offset = end;
        session.updated_ms = now;
        self.write_state(&session)?;
        let result = session.offset;
        sessions.insert(upload_id.to_owned(), session);
        Ok(result)
    }

    pub fn finish(
        &self,
        device_id: &str,
        upload_id: &str,
        sha256: &str,
    ) -> Result<FinishOutcome, UploadError> {
        if !valid_id(upload_id) {
            return Err(UploadError::NotFound);
        }
        let now = now_ms();
        let mut sessions = self.sessions.lock().expect("upload lock");
        let mut session = sessions
            .get(upload_id)
            .cloned()
            .ok_or(UploadError::NotFound)?;
        if session.device_id != device_id {
            return Err(UploadError::NotFound);
        }
        if expired(&session, now) {
            sessions.remove(upload_id);
            self.remove_files(&session);
            return Err(UploadError::NotFound);
        }
        if session.state == UploadState::Completed {
            if session.sha256.as_deref() == Some(sha256) {
                if let Some(entry) = session.entry.clone() {
                    return Ok(FinishOutcome {
                        entry,
                        repeated: true,
                    });
                }
            }
            return Err(UploadError::Conflict("upload already completed".into()));
        }
        if session.offset != session.size {
            return Err(UploadError::Conflict("upload is incomplete".into()));
        }
        let handle = self.roots.get(&session.root).ok_or(UploadError::NotFound)?;
        let temp = temp_rel(upload_id).expect("validated id");
        let actual = hash_internal(&handle.root, &temp)?;
        if actual != sha256.to_ascii_lowercase() {
            sessions.remove(upload_id);
            self.remove_files(&session);
            return Err(UploadError::ChecksumMismatch);
        }
        if let Some(mtime_ms) = session.mtime_ms {
            let fd = handle.root.open_internal(temp.as_str(), OFlags::WRONLY)?;
            let times = Timestamps {
                last_access: Timespec {
                    tv_sec: 0,
                    tv_nsec: UTIME_OMIT,
                },
                last_modification: Timespec {
                    tv_sec: mtime_ms.div_euclid(1000),
                    tv_nsec: (mtime_ms.rem_euclid(1000) * 1_000_000) as _,
                },
            };
            futimens(&fd, &times).map_err(io_err)?;
            fsync(&fd).map_err(io_err)?;
        } else {
            let fd = handle.root.open_internal(temp.as_str(), OFlags::RDONLY)?;
            fsync(&fd).map_err(io_err)?;
        }

        let dir =
            SafeRel::parse(&session.dir).map_err(|err| UploadError::Invalid(err.to_string()))?;
        let name =
            SafeName::parse(&session.name).map_err(|err| UploadError::Invalid(err.to_string()))?;
        let (dest, no_replace) = resolve_destination(&handle.root, &dir, &name, session.conflict)
            .map_err(|err| match err.kind() {
            io::ErrorKind::AlreadyExists => UploadError::Exists,
            io::ErrorKind::IsADirectory => {
                UploadError::Conflict("refusing to overwrite a directory".into())
            }
            _ => err.into(),
        })?;
        if is_denied(&dest) {
            return Err(UploadError::Forbidden);
        }
        handle.root.rename_internal(&temp, &dest, no_replace)?;
        handle.root.sync_dir(&dir)?;
        let entry = stat(&handle.root, &dest)?;

        session.state = UploadState::Completed;
        session.sha256 = Some(actual);
        session.entry = Some(entry.clone());
        session.updated_ms = now;
        self.write_state(&session)?;
        sessions.insert(upload_id.to_owned(), session);
        Ok(FinishOutcome {
            entry,
            repeated: false,
        })
    }

    pub fn delete(&self, device_id: &str, upload_id: &str) -> Result<(), UploadError> {
        if !valid_id(upload_id) {
            return Ok(());
        }
        let mut sessions = self.sessions.lock().expect("upload lock");
        if let Some(session) = sessions.get(upload_id) {
            if session.device_id == device_id {
                let session = sessions.remove(upload_id).expect("just checked");
                self.remove_files(&session);
            }
        }
        Ok(())
    }

    pub fn has_active(&self) -> bool {
        self.sessions
            .lock()
            .expect("upload lock")
            .values()
            .any(|session| session.state == UploadState::Active)
    }

    pub fn reconcile_all(&self) -> io::Result<()> {
        let now = now_ms();
        let mut sessions = self.sessions.lock().expect("upload lock");
        let ids: Vec<String> = sessions.keys().cloned().collect();
        for id in ids {
            let Some(session) = sessions.get(&id).cloned() else {
                continue;
            };
            if expired(&session, now) {
                sessions.remove(&id);
                self.remove_files(&session);
                continue;
            }
            if session.state != UploadState::Active {
                continue;
            }
            let Some(handle) = self.roots.get(&session.root) else {
                sessions.remove(&id);
                self.remove_files(&session);
                continue;
            };
            let temp = temp_rel(&id).expect("validated id");
            match handle.root.stat_internal(&temp) {
                Ok(stat) => {
                    let size = u64::try_from(stat.st_size).unwrap_or(0);
                    if size < session.offset {
                        sessions.remove(&id);
                        self.remove_files(&session);
                    } else if size > session.offset {
                        let fd = handle.root.open_internal(temp.as_str(), OFlags::WRONLY)?;
                        let file = File::from(fd);
                        file.set_len(session.offset)?;
                        file.sync_all()?;
                    }
                }
                Err(err) if err.kind() == io::ErrorKind::NotFound => {
                    sessions.remove(&id);
                    self.remove_files(&session);
                }
                Err(err) => return Err(err),
            }
        }
        Ok(())
    }

    fn state_path(&self, upload_id: &str) -> PathBuf {
        self.state_dir.join(format!("{upload_id}.json"))
    }

    fn write_state(&self, session: &UploadSession) -> io::Result<()> {
        let json = serde_json::to_vec_pretty(session)
            .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
        let path = self.state_path(&session.upload_id);
        let tmp = path.with_extension("json.tmp");
        let mut options = OpenOptions::new();
        options.write(true).create(true).truncate(true).mode(0o600);
        let mut file = options.open(&tmp)?;
        file.write_all(&json)?;
        file.sync_all()?;
        drop(file);
        std_fs::rename(&tmp, &path)?;
        Ok(())
    }

    fn remove_files(&self, session: &UploadSession) {
        let _ = std_fs::remove_file(self.state_path(&session.upload_id));
        if let Some(handle) = self.roots.get(&session.root) {
            if let Ok(temp) = temp_rel(&session.upload_id) {
                let _ = handle.root.unlink_internal(&temp);
            }
        }
    }
}

impl UploadStatus {
    pub fn from_session(session: &UploadSession) -> Self {
        Self {
            upload_id: session.upload_id.clone(),
            offset: session.offset,
            size: session.size,
            chunk_size: session.chunk_size,
            state: session.state,
        }
    }
}

fn expired(session: &UploadSession, now: i64) -> bool {
    let limit = match session.state {
        UploadState::Active => IDLE_EXPIRY_MS,
        UploadState::Completed => TOMBSTONE_MS,
    };
    now.saturating_sub(session.updated_ms) > limit
}

fn temp_rel(upload_id: &str) -> io::Result<SafeRel> {
    SafeRel::parse(&format!("{TMP_DIR}/{upload_id}.part"))
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidInput, err))
}

fn hash_internal(root: &Root, rel: &SafeRel) -> Result<String, UploadError> {
    let fd = root.open_internal(rel.as_str(), OFlags::RDONLY)?;
    let mut file = File::from(fd);
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hex(&hasher.finalize()))
}

fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        use std::fmt::Write as _;
        let _ = write!(out, "{byte:02x}");
    }
    out
}

pub(crate) fn random_id() -> String {
    let mut bytes = [0u8; 18];
    if let Ok(mut file) = File::open("/dev/urandom") {
        if file.read_exact(&mut bytes).is_ok() {
            return base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes);
        }
    }
    let counter = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    let fallback = format!("{}-{}-{counter}", now_ms(), std::process::id());
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(fallback.as_bytes())
}

fn valid_id(id: &str) -> bool {
    (16..=64).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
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
    use sha2::{Digest, Sha256};
    use std::os::unix::fs::MetadataExt;

    struct Fixture {
        root_dir: tempfile::TempDir,
        state_dir: tempfile::TempDir,
        roots: RootMap,
    }

    impl Fixture {
        fn new() -> Self {
            let root_dir = tempfile::tempdir().unwrap();
            let state_dir = tempfile::tempdir().unwrap();
            let root = Root::open_path(root_dir.path()).unwrap();
            let mut roots = RootMap::new();
            roots.insert("home".into(), RootHandle::new(root, true));
            Self {
                root_dir,
                state_dir,
                roots,
            }
        }

        fn manager(&self) -> UploadManager {
            UploadManager::new(self.state_dir.path(), self.roots.clone()).unwrap()
        }

        fn request(&self, name: &str, size: u64) -> CreateUpload {
            CreateUpload {
                root: "home".into(),
                dir: String::new(),
                name: name.into(),
                size,
                mtime_ms: None,
                conflict: ConflictPolicy::Reject,
            }
        }
    }

    fn digest(data: &[u8]) -> String {
        let mut hasher = Sha256::new();
        hasher.update(data);
        hex(&hasher.finalize())
    }

    #[test]
    fn create_append_finish_roundtrip() {
        let fixture = Fixture::new();
        let manager = fixture.manager();
        let session = manager
            .create("device-a", fixture.request("a.txt", 11))
            .unwrap();
        assert_eq!(session.offset, 0);
        assert_eq!(
            manager
                .append("device-a", &session.upload_id, 0, b"hello ")
                .unwrap(),
            6
        );
        assert_eq!(
            manager
                .append("device-a", &session.upload_id, 6, b"world")
                .unwrap(),
            11
        );
        let outcome = manager
            .finish("device-a", &session.upload_id, &digest(b"hello world"))
            .unwrap();
        assert!(!outcome.repeated);
        assert_eq!(outcome.entry.name, "a.txt");
        assert_eq!(
            std::fs::read(fixture.root_dir.path().join("a.txt")).unwrap(),
            b"hello world"
        );
        let mode = std::fs::metadata(fixture.root_dir.path().join("a.txt"))
            .unwrap()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600);
    }

    #[test]
    fn offset_mismatch_reports_real_offset() {
        let fixture = Fixture::new();
        let manager = fixture.manager();
        let session = manager
            .create("device-a", fixture.request("a.txt", 10))
            .unwrap();
        manager
            .append("device-a", &session.upload_id, 0, b"abcd")
            .unwrap();
        match manager.append("device-a", &session.upload_id, 0, b"x") {
            Err(UploadError::OffsetMismatch { actual }) => assert_eq!(actual, 4),
            other => panic!("unexpected result: {other:?}"),
        }
        assert_eq!(
            manager.head("device-a", &session.upload_id).unwrap().offset,
            4
        );
    }

    #[test]
    fn checksum_mismatch_aborts_session() {
        let fixture = Fixture::new();
        let manager = fixture.manager();
        let session = manager
            .create("device-a", fixture.request("a.txt", 3))
            .unwrap();
        manager
            .append("device-a", &session.upload_id, 0, b"abc")
            .unwrap();
        assert!(matches!(
            manager.finish("device-a", &session.upload_id, &digest(b"wrong")),
            Err(UploadError::ChecksumMismatch)
        ));
        assert!(matches!(
            manager.head("device-a", &session.upload_id),
            Err(UploadError::NotFound)
        ));
        assert!(!fixture.root_dir.path().join("a.txt").exists());
    }

    #[test]
    fn conflict_policies_apply_at_finish() {
        let fixture = Fixture::new();
        let manager = fixture.manager();
        let reject = manager
            .create("device-a", fixture.request("a.txt", 3))
            .unwrap();
        std::fs::write(fixture.root_dir.path().join("a.txt"), b"old").unwrap();
        manager
            .append("device-a", &reject.upload_id, 0, b"new")
            .unwrap();
        assert!(matches!(
            manager.finish("device-a", &reject.upload_id, &digest(b"new")),
            Err(UploadError::Exists)
        ));
        assert!(matches!(
            manager.create("device-a", fixture.request("a.txt", 3)),
            Err(UploadError::Exists)
        ));

        let mut rename = fixture.request("a.txt", 3);
        rename.conflict = ConflictPolicy::Rename;
        let session = manager.create("device-a", rename).unwrap();
        manager
            .append("device-a", &session.upload_id, 0, b"new")
            .unwrap();
        let outcome = manager
            .finish("device-a", &session.upload_id, &digest(b"new"))
            .unwrap();
        assert_eq!(outcome.entry.name, "a (1).txt");

        let mut overwrite = fixture.request("a.txt", 3);
        overwrite.conflict = ConflictPolicy::Overwrite;
        let session = manager.create("device-a", overwrite).unwrap();
        manager
            .append("device-a", &session.upload_id, 0, b"new")
            .unwrap();
        manager
            .finish("device-a", &session.upload_id, &digest(b"new"))
            .unwrap();
        assert_eq!(
            std::fs::read(fixture.root_dir.path().join("a.txt")).unwrap(),
            b"new"
        );
    }

    #[test]
    fn overwrite_directory_is_refused() {
        let fixture = Fixture::new();
        std::fs::create_dir(fixture.root_dir.path().join("dir")).unwrap();
        let manager = fixture.manager();
        let mut request = fixture.request("dir", 1);
        request.conflict = ConflictPolicy::Overwrite;
        assert!(matches!(
            manager.create("device-a", request),
            Err(UploadError::Conflict(_))
        ));
    }

    #[test]
    fn restart_resumes_and_truncates_unacknowledged_bytes() {
        let fixture = Fixture::new();
        let manager = fixture.manager();
        let session = manager
            .create("device-a", fixture.request("a.txt", 10))
            .unwrap();
        manager
            .append("device-a", &session.upload_id, 0, b"abcd")
            .unwrap();
        let temp = fixture
            .root_dir
            .path()
            .join(".palmpc/tmp")
            .join(format!("{}.part", session.upload_id));
        let mut file = OpenOptions::new().append(true).open(&temp).unwrap();
        file.write_all(b"xyz").unwrap();
        drop(file);
        drop(manager);

        let manager = fixture.manager();
        assert_eq!(
            manager.head("device-a", &session.upload_id).unwrap().offset,
            4
        );
        assert_eq!(std::fs::metadata(&temp).unwrap().len(), 4);
        manager
            .append("device-a", &session.upload_id, 4, b"efghij")
            .unwrap();
        manager
            .finish("device-a", &session.upload_id, &digest(b"abcdefghij"))
            .unwrap();
        assert_eq!(
            std::fs::read(fixture.root_dir.path().join("a.txt")).unwrap(),
            b"abcdefghij"
        );
    }

    #[test]
    fn active_session_limit_is_per_device() {
        let fixture = Fixture::new();
        let manager = fixture.manager();
        for index in 0..MAX_ACTIVE_PER_DEVICE {
            manager
                .create("device-a", fixture.request(&format!("{index}.txt"), 1))
                .unwrap();
        }
        assert!(matches!(
            manager.create("device-a", fixture.request("extra.txt", 1)),
            Err(UploadError::TooManySessions)
        ));
        manager
            .create("device-b", fixture.request("other.txt", 1))
            .unwrap();
    }

    #[test]
    fn finish_is_idempotent_and_delete_forgets_tombstone() {
        let fixture = Fixture::new();
        let manager = fixture.manager();
        let session = manager
            .create("device-a", fixture.request("a.txt", 3))
            .unwrap();
        manager
            .append("device-a", &session.upload_id, 0, b"abc")
            .unwrap();
        let hash = digest(b"abc");
        manager
            .finish("device-a", &session.upload_id, &hash)
            .unwrap();
        let repeat = manager
            .finish("device-a", &session.upload_id, &hash)
            .unwrap();
        assert!(repeat.repeated);
        assert!(matches!(
            manager.finish("device-a", &session.upload_id, &digest(b"other")),
            Err(UploadError::Conflict(_))
        ));
        manager.delete("device-a", &session.upload_id).unwrap();
        assert!(matches!(
            manager.head("device-a", &session.upload_id),
            Err(UploadError::NotFound)
        ));
        manager.delete("device-a", &session.upload_id).unwrap();
    }

    #[test]
    fn mtime_is_applied_on_finish() {
        let fixture = Fixture::new();
        let manager = fixture.manager();
        let mut request = fixture.request("a.txt", 3);
        request.mtime_ms = Some(1_600_000_000_123);
        let session = manager.create("device-a", request).unwrap();
        manager
            .append("device-a", &session.upload_id, 0, b"abc")
            .unwrap();
        manager
            .finish("device-a", &session.upload_id, &digest(b"abc"))
            .unwrap();
        let meta = std::fs::metadata(fixture.root_dir.path().join("a.txt")).unwrap();
        assert_eq!(meta.mtime(), 1_600_000_000);
        assert_eq!(meta.mtime_nsec(), 123_000_000);
    }

    #[test]
    fn other_device_cannot_read_or_abort() {
        let fixture = Fixture::new();
        let manager = fixture.manager();
        let session = manager
            .create("device-a", fixture.request("a.txt", 3))
            .unwrap();
        assert!(matches!(
            manager.head("device-b", &session.upload_id),
            Err(UploadError::NotFound)
        ));
        assert!(matches!(
            manager.append("device-b", &session.upload_id, 0, b"abc"),
            Err(UploadError::NotFound)
        ));
        manager.delete("device-b", &session.upload_id).unwrap();
        assert!(manager.head("device-a", &session.upload_id).is_ok());
    }
}
