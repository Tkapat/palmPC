//! High-level filesystem operations built exclusively on [`Root`].
//!
//! Nothing in this module builds an absolute path. Conflict handling and
//! trash semantics follow the protocol plan.

use std::cmp::Ordering;
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::OwnedFd;
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};

use base64::Engine;
use rustix::fs::{self, fstatvfs, AtFlags, Dir, FileType, Mode, OFlags, Stat};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::confined::{io_err, is_denied, Root};
use crate::path::{PathError, SafeName, SafeRel};

const TRASH_DIR: &str = ".palmpc/trash";
const TMP_DIR: &str = ".palmpc/tmp";

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EntryKind {
    File,
    Dir,
    Symlink,
    Other,
}

impl EntryKind {
    pub fn is_dir(self) -> bool {
        matches!(self, EntryKind::Dir)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    pub name: String,
    pub path: String,
    pub kind: EntryKind,
    pub size: u64,
    pub mtime_ms: i64,
}

impl Entry {
    fn from_stat(name: String, path: &SafeRel, stat: &Stat) -> Self {
        let file_type = FileType::from_raw_mode(stat.st_mode);
        let kind = match file_type {
            FileType::RegularFile => EntryKind::File,
            FileType::Directory => EntryKind::Dir,
            FileType::Symlink => EntryKind::Symlink,
            _ => EntryKind::Other,
        };
        let size = if kind == EntryKind::Dir {
            0
        } else {
            u64::try_from(stat.st_size).unwrap_or(0)
        };
        Self {
            name,
            path: path.as_str().to_owned(),
            kind,
            size,
            mtime_ms: stat.st_mtime.saturating_mul(1000) + (stat.st_mtime_nsec / 1_000_000) as i64,
        }
    }

    pub fn is_dir(&self) -> bool {
        self.kind.is_dir()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SortKey {
    Name,
    Size,
    Mtime,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SortOrder {
    Asc,
    Desc,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConflictPolicy {
    #[default]
    Reject,
    Rename,
    Overwrite,
}

#[derive(Debug, Clone)]
pub struct ListOptions {
    pub sort: SortKey,
    pub order: SortOrder,
    pub dirs_first: bool,
    pub show_hidden: bool,
    pub limit: usize,
    pub cursor: Option<String>,
}

impl Default for ListOptions {
    fn default() -> Self {
        Self {
            sort: SortKey::Name,
            order: SortOrder::Asc,
            dirs_first: true,
            show_hidden: false,
            limit: 500,
            cursor: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ListPage {
    pub entries: Vec<Entry>,
    pub next_cursor: Option<String>,
    pub skipped_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrashEntry {
    pub trash_id: String,
    pub root: String,
    pub original_path: String,
    pub name: String,
    pub kind: EntryKind,
    pub size: u64,
    pub mtime_ms: i64,
    pub deleted_ms: i64,
    pub deleted_by: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HashResult {
    pub sha256: String,
    pub size: u64,
    pub mtime_ms: i64,
}

#[derive(Debug, Clone)]
pub struct DeleteResult {
    pub permanent: bool,
    pub trashed: Option<TrashEntry>,
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message.to_owned())
}

fn conflict() -> io::Error {
    io::Error::new(io::ErrorKind::AlreadyExists, "destination exists")
}

fn path_error(err: PathError) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, err.to_string())
}

fn now_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

fn stat_entry(root: &Root, rel: &SafeRel) -> io::Result<Entry> {
    let stat = root.stat(rel)?;
    let name = rel.file_name().unwrap_or("").to_owned();
    Ok(Entry::from_stat(name, rel, &stat))
}

/// Stat one entry.
pub fn stat(root: &Root, rel: &SafeRel) -> io::Result<Entry> {
    stat_entry(root, rel)
}

/// Free and total bytes for the filesystem backing a root.
pub fn capacity(root: &Root) -> io::Result<(u64, u64)> {
    let vfs = fstatvfs(root.as_fd()).map_err(io_err)?;
    Ok((
        vfs.f_bavail.saturating_mul(vfs.f_frsize),
        vfs.f_blocks.saturating_mul(vfs.f_frsize),
    ))
}

/// List a directory with sorting, paging and non-UTF-8 skipping.
pub fn list(root: &Root, dir: &SafeRel, opts: &ListOptions) -> io::Result<ListPage> {
    let limit = opts.limit.clamp(1, 1000);
    let fd = root.open_dir(dir)?;
    let raw = Dir::read_from(&fd).map_err(io_err)?;

    let mut entries = Vec::new();
    let mut skipped_count = 0u64;
    for entry in raw {
        let entry = entry.map_err(io_err)?;
        let name_c = entry.file_name();
        if name_c == c"." || name_c == c".." {
            continue;
        }
        let Some(name) = std::str::from_utf8(name_c.to_bytes()).ok() else {
            skipped_count += 1;
            continue;
        };
        if !opts.show_hidden && name.starts_with('.') {
            continue;
        }
        let name_owned = SafeName::parse(name).map_err(path_error)?;
        let child = dir.join_name(&name_owned).map_err(path_error)?;
        if is_denied(&child) {
            continue;
        }
        let stat = match fs::statat(&fd, name, AtFlags::SYMLINK_NOFOLLOW) {
            Ok(stat) => stat,
            Err(_) => continue,
        };
        entries.push(Entry::from_stat(name.to_owned(), &child, &stat));
    }

    entries.sort_by(|a, b| compare_entries(a, b, opts));
    let start = match opts.cursor.as_deref() {
        Some(cursor) => {
            let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD
                .decode(cursor)
                .map_err(|_| invalid("invalid cursor"))?;
            let text = String::from_utf8(raw).map_err(|_| invalid("invalid cursor"))?;
            text.parse::<usize>()
                .map_err(|_| invalid("invalid cursor"))?
        }
        None => 0,
    }
    .min(entries.len());
    let end = start.saturating_add(limit).min(entries.len());
    let page = entries[start..end].to_vec();
    let next_cursor = if end < entries.len() {
        Some(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(end.to_string().as_bytes()))
    } else {
        None
    };
    Ok(ListPage {
        entries: page,
        next_cursor,
        skipped_count,
    })
}

fn compare_entries(a: &Entry, b: &Entry, opts: &ListOptions) -> Ordering {
    if opts.dirs_first && a.is_dir() != b.is_dir() {
        return if a.is_dir() {
            Ordering::Less
        } else {
            Ordering::Greater
        };
    }
    let field = match opts.sort {
        SortKey::Name => a.name.cmp(&b.name),
        SortKey::Size => a.size.cmp(&b.size),
        SortKey::Mtime => a.mtime_ms.cmp(&b.mtime_ms),
    };
    let field = match opts.order {
        SortOrder::Asc => field,
        SortOrder::Desc => field.reverse(),
    };
    if field == Ordering::Equal {
        a.name.cmp(&b.name)
    } else {
        field
    }
}

/// Create a directory. Idempotent when the target is already a directory.
pub fn mkdir(root: &Root, rel: &SafeRel) -> io::Result<Entry> {
    if rel.is_root() {
        return stat_entry(root, rel);
    }
    match root.stat(rel) {
        Ok(stat) => {
            if FileType::from_raw_mode(stat.st_mode) == FileType::Directory {
                return Ok(Entry::from_stat(
                    rel.file_name().unwrap_or("").to_owned(),
                    rel,
                    &stat,
                ));
            }
            Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "a non-directory already exists",
            ))
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            root.mkdir(rel)?;
            if let Some(parent) = rel.parent() {
                root.sync_dir(&parent)?;
            }
            stat_entry(root, rel)
        }
        Err(err) => Err(err),
    }
}

fn split_extension(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(index) if index > 0 => (&name[..index], &name[index..]),
        _ => (name, ""),
    }
}

fn next_free_name(root: &Root, dest_dir: &SafeRel, base: &SafeName) -> io::Result<SafeName> {
    let (stem, extension) = split_extension(base.as_str());
    for number in 1..10_000u32 {
        let candidate = if extension.is_empty() {
            format!("{stem} ({number})")
        } else {
            format!("{stem} ({number}){extension}")
        };
        let name = SafeName::parse(&candidate).map_err(path_error)?;
        let rel = dest_dir.join_name(&name).map_err(path_error)?;
        match root.stat(&rel) {
            Ok(_) => continue,
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(name),
            Err(err) => return Err(err),
        }
    }
    Err(conflict())
}

pub(crate) fn resolve_destination(
    root: &Root,
    dest_dir: &SafeRel,
    base: &SafeName,
    policy: ConflictPolicy,
) -> io::Result<(SafeRel, bool)> {
    let candidate = dest_dir.join_name(base).map_err(path_error)?;
    match root.stat(&candidate) {
        Ok(stat) => match policy {
            ConflictPolicy::Reject => Err(conflict()),
            ConflictPolicy::Rename => {
                let alt = next_free_name(root, dest_dir, base)?;
                Ok((dest_dir.join_name(&alt).map_err(path_error)?, true))
            }
            ConflictPolicy::Overwrite => {
                if FileType::from_raw_mode(stat.st_mode) == FileType::Directory {
                    Err(io::Error::new(
                        io::ErrorKind::IsADirectory,
                        "refusing to overwrite a directory",
                    ))
                } else {
                    Ok((candidate, false))
                }
            }
        },
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok((candidate, true)),
        Err(err) => Err(err),
    }
}

/// Rename an entry inside a single root.
pub fn rename(
    root: &Root,
    src: &SafeRel,
    new_name: &SafeName,
    policy: ConflictPolicy,
) -> io::Result<Entry> {
    if src.is_root() {
        return Err(invalid("cannot rename the root"));
    }
    let parent = src.parent().expect("non-root path has a parent");
    let direct = parent.join_name(new_name).map_err(path_error)?;
    if direct == *src {
        return stat_entry(root, src);
    }
    let (dest, no_replace) = resolve_destination(root, &parent, new_name, policy)?;
    root.rename(src, &dest, no_replace)?;
    root.sync_dir(&parent)?;
    stat_entry(root, &dest)
}

fn unique_temp(root: &Root, dir: &SafeRel, label: &str) -> io::Result<(SafeRel, OwnedFd)> {
    let pid = std::process::id();
    for _ in 0..128 {
        let counter = TEMP_COUNTER.fetch_add(1, AtomicOrdering::Relaxed);
        let name = format!(".palmpc-{label}-{pid}-{counter}");
        let name = SafeName::parse(&name).map_err(path_error)?;
        let rel = dir.join_name(&name).map_err(path_error)?;
        match root.open_with_mode(
            &rel,
            OFlags::CREATE | OFlags::EXCL | OFlags::WRONLY,
            Mode::from_raw_mode(0o600),
        ) {
            Ok(fd) => return Ok((rel, fd)),
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(err),
        }
    }
    Err(conflict())
}

/// Copy one regular file to `dest_dir` in another (or the same) root.
pub fn copy_file_between(
    src_root: &Root,
    src: &SafeRel,
    dst_root: &Root,
    dest_dir: &SafeRel,
    policy: ConflictPolicy,
) -> io::Result<Entry> {
    let src_stat = src_root.stat(src)?;
    if FileType::from_raw_mode(src_stat.st_mode) != FileType::RegularFile {
        return Err(invalid("only regular files can be copied"));
    }
    let base = SafeName::parse(src.file_name().unwrap_or("")).map_err(path_error)?;
    let (dest, no_replace) = resolve_destination(dst_root, dest_dir, &base, policy)?;
    let (temp, temp_fd) = unique_temp(dst_root, dest_dir, "copy")?;
    let src_fd = src_root.open_file(src)?;

    let result: io::Result<()> = (|| {
        let mut src_file = File::from(src_fd);
        let mut dst_file = File::from(temp_fd);
        io::copy(&mut src_file, &mut dst_file)?;
        rustix::fs::fchmod(&dst_file, Mode::from_raw_mode(src_stat.st_mode & 0o7777))
            .map_err(io_err)?;
        dst_file.sync_all()?;
        drop(dst_file);
        dst_root.rename(&temp, &dest, no_replace)?;
        dst_root.sync_dir(dest_dir)?;
        Ok(())
    })();

    if let Err(err) = result {
        let _ = dst_root.unlink_file(&temp);
        return Err(err);
    }
    stat_entry(dst_root, &dest)
}

/// Copy one regular file within a single root.
pub fn copy_file(
    root: &Root,
    src: &SafeRel,
    dest_dir: &SafeRel,
    policy: ConflictPolicy,
) -> io::Result<Entry> {
    copy_file_between(root, src, root, dest_dir, policy)
}

/// Move an entry within one root using an atomic rename.
pub fn move_path(
    root: &Root,
    src: &SafeRel,
    dest_dir: &SafeRel,
    policy: ConflictPolicy,
) -> io::Result<Entry> {
    if src.is_root() {
        return Err(invalid("cannot move the root"));
    }
    let base = SafeName::parse(src.file_name().unwrap_or("")).map_err(path_error)?;
    let direct = dest_dir.join_name(&base).map_err(path_error)?;
    if direct == *src {
        return stat_entry(root, src);
    }
    let (dest, no_replace) = resolve_destination(root, dest_dir, &base, policy)?;
    root.rename(src, &dest, no_replace)?;
    if let Some(parent) = src.parent() {
        root.sync_dir(&parent)?;
    }
    root.sync_dir(dest_dir)?;
    stat_entry(root, &dest)
}

/// Move a regular file across roots: copy, verify SHA-256 and unchanged source,
/// then delete the source.
pub fn move_between(
    src_root: &Root,
    src: &SafeRel,
    dst_root: &Root,
    dest_dir: &SafeRel,
    policy: ConflictPolicy,
) -> io::Result<Entry> {
    let before = src_root.stat(src)?;
    let entry = copy_file_between(src_root, src, dst_root, dest_dir, policy)?;
    let source_hash = hash_file(src_root, src)?;
    let dest = SafeRel::parse(&entry.path).map_err(path_error)?;
    let dest_hash = hash_file(dst_root, &dest)?;
    let after = src_root.stat(src)?;
    if source_hash != dest_hash
        || before.st_ino != after.st_ino
        || before.st_size != after.st_size
        || before.st_mtime != after.st_mtime
        || before.st_mtime_nsec != after.st_mtime_nsec
    {
        let _ = dst_root.unlink_file(&dest);
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "source changed or copy verification failed",
        ));
    }
    src_root.unlink_file(src)?;
    if let Some(parent) = src.parent() {
        src_root.sync_dir(&parent)?;
    }
    Ok(entry)
}

/// Stream SHA-256 of a regular file and detect concurrent modification.
pub fn hash_file_checked(root: &Root, rel: &SafeRel) -> io::Result<HashResult> {
    let fd = root.open_file(rel)?;
    let before = fs::fstat(&fd).map_err(io_err)?;
    if FileType::from_raw_mode(before.st_mode) != FileType::RegularFile {
        return Err(invalid("only regular files can be hashed"));
    }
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
    let after = fs::fstat(&file).map_err(io_err)?;
    if before.st_dev != after.st_dev
        || before.st_ino != after.st_ino
        || before.st_size != after.st_size
        || before.st_mtime != after.st_mtime
        || before.st_mtime_nsec != after.st_mtime_nsec
        || before.st_ctime != after.st_ctime
        || before.st_ctime_nsec != after.st_ctime_nsec
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "file changed while hashing",
        ));
    }
    Ok(HashResult {
        sha256: hex(&hasher.finalize()),
        size: u64::try_from(before.st_size).unwrap_or(0),
        mtime_ms: before.st_mtime.saturating_mul(1000) + (before.st_mtime_nsec / 1_000_000) as i64,
    })
}

/// Stream SHA-256 of a regular file.
pub fn hash_file(root: &Root, rel: &SafeRel) -> io::Result<[u8; 32]> {
    let result = hash_file_checked(root, rel)?;
    let mut out = [0u8; 32];
    for (index, chunk) in result.sha256.as_bytes().chunks_exact(2).enumerate() {
        let text = std::str::from_utf8(chunk).expect("hex is ASCII");
        out[index] = u8::from_str_radix(text, 16).expect("valid hex");
    }
    Ok(out)
}

fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        use std::fmt::Write as _;
        let _ = write!(out, "{byte:02x}");
    }
    out
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchPage {
    pub entries: Vec<Entry>,
    pub truncated: bool,
    pub skipped_count: u64,
}

struct SearchState {
    query: String,
    entries: Vec<Entry>,
    visited: usize,
    skipped: u64,
    truncated: bool,
    deadline: std::time::Instant,
    max_visited: usize,
}

/// Recursive case-insensitive name search with the v0.8 default bounds.
pub fn search(root: &Root, dir: &SafeRel, query: &str, limit: usize) -> io::Result<SearchPage> {
    search_bounded(root, dir, query, limit, 50_000, 5)
}

/// Search with explicit bounds (used by tests and config).
pub fn search_bounded(
    root: &Root,
    dir: &SafeRel,
    query: &str,
    limit: usize,
    max_visited: usize,
    max_seconds: u64,
) -> io::Result<SearchPage> {
    if query.is_empty() || query.len() > 256 || !(1..=500).contains(&limit) {
        return Err(invalid("invalid search query or limit"));
    }
    let stat = root.stat(dir)?;
    if FileType::from_raw_mode(stat.st_mode) != FileType::Directory {
        return Err(invalid("search path is not a directory"));
    }
    let mut state = SearchState {
        query: query.to_lowercase(),
        entries: Vec::new(),
        visited: 0,
        skipped: 0,
        truncated: false,
        deadline: std::time::Instant::now() + std::time::Duration::from_secs(max_seconds),
        max_visited,
    };
    search_walk(root, dir, &mut state)?;
    state
        .entries
        .sort_by(|a, b| a.path.as_bytes().cmp(b.path.as_bytes()));
    let mut truncated = state.truncated;
    if state.entries.len() > limit {
        state.entries.truncate(limit);
        truncated = true;
    }
    Ok(SearchPage {
        entries: state.entries,
        truncated,
        skipped_count: state.skipped,
    })
}

fn search_walk(root: &Root, dir: &SafeRel, state: &mut SearchState) -> io::Result<()> {
    if state.truncated {
        return Ok(());
    }
    for raw in root.read_dir(dir)? {
        if state.truncated {
            break;
        }
        if state.visited >= state.max_visited || std::time::Instant::now() >= state.deadline {
            state.truncated = true;
            break;
        }
        state.visited += 1;
        let Some(name) = raw.name_str() else {
            state.skipped += 1;
            continue;
        };
        if name.starts_with('.') {
            continue;
        }
        let safe_name = SafeName::parse(name).map_err(path_error)?;
        let child = dir.join_name(&safe_name).map_err(path_error)?;
        if is_denied(&child) {
            continue;
        }
        let stat = root.stat(&child)?;
        let file_type = FileType::from_raw_mode(stat.st_mode);
        if name.to_lowercase().contains(&state.query) {
            state
                .entries
                .push(Entry::from_stat(name.to_owned(), &child, &stat));
        }
        if file_type == FileType::Directory {
            search_walk(root, &child, state)?;
        }
    }
    Ok(())
}

fn ensure_internal_dirs(root: &Root) -> io::Result<()> {
    let trash = SafeRel::parse(TRASH_DIR).expect("constant path");
    let tmp = SafeRel::parse(TMP_DIR).expect("constant path");
    root.mkdir_all_internal(&trash)?;
    root.mkdir_all_internal(&tmp)?;
    Ok(())
}

fn trash_meta_rel(id: &str) -> SafeRel {
    SafeRel::parse(&format!("{TRASH_DIR}/{id}.json")).expect("generated trash id is safe")
}

fn trash_payload_rel(id: &str) -> SafeRel {
    SafeRel::parse(&format!("{TRASH_DIR}/{id}")).expect("generated trash id is safe")
}

fn read_trash_meta(root: &Root, id: &str) -> io::Result<TrashEntry> {
    let fd = root.open_internal(trash_meta_rel(id).as_str(), OFlags::RDONLY)?;
    let mut file = File::from(fd);
    let mut text = String::new();
    file.read_to_string(&mut text)?;
    serde_json::from_str(&text).map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))
}

fn write_trash_meta(root: &Root, entry: &TrashEntry) -> io::Result<()> {
    ensure_internal_dirs(root)?;
    let json = serde_json::to_vec_pretty(entry)
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
    let id = &entry.trash_id;
    let tmp = SafeRel::parse(&format!("{TRASH_DIR}/{id}.json.tmp")).expect("generated id");
    let fd = root.open_internal_with_mode(
        tmp.as_str(),
        OFlags::CREATE | OFlags::TRUNC | OFlags::WRONLY,
        Mode::from_raw_mode(0o600),
    )?;
    {
        let mut file = File::from(fd);
        file.write_all(&json)?;
        file.sync_all()?;
    }
    let meta = trash_meta_rel(id);
    root.rename_internal(&tmp, &meta, false)?;
    root.sync_dir_internal(&SafeRel::parse(TRASH_DIR).expect("constant path"))
}

fn unique_trash_id(root: &Root) -> io::Result<String> {
    for _ in 0..128 {
        let counter = TEMP_COUNTER.fetch_add(1, AtomicOrdering::Relaxed);
        let mut hasher = Sha256::new();
        hasher.update(now_ms().to_le_bytes());
        hasher.update(std::process::id().to_le_bytes());
        hasher.update(counter.to_le_bytes());
        let digest = hasher.finalize();
        let id = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(&digest[..16]);
        match root.open_internal(trash_payload_rel(&id).as_str(), OFlags::RDONLY) {
            Ok(_) => continue,
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(id),
            Err(err) => return Err(err),
        }
    }
    Err(conflict())
}

/// Move an entry into `<root>/.palmpc/trash` and write its metadata.
pub fn trash(
    root: &Root,
    root_id: &str,
    rel: &SafeRel,
    deleted_by: &str,
) -> io::Result<TrashEntry> {
    if rel.is_root() {
        return Err(invalid("cannot trash the root"));
    }
    let stat = root.stat(rel)?;
    ensure_internal_dirs(root)?;
    let id = unique_trash_id(root)?;
    let payload = trash_payload_rel(&id);
    root.rename_internal(rel, &payload, true)?;
    if let Some(parent) = rel.parent() {
        root.sync_dir(&parent)?;
    }
    let file_type = FileType::from_raw_mode(stat.st_mode);
    let kind = match file_type {
        FileType::RegularFile => EntryKind::File,
        FileType::Directory => EntryKind::Dir,
        FileType::Symlink => EntryKind::Symlink,
        _ => EntryKind::Other,
    };
    let size = if kind == EntryKind::Dir {
        0
    } else {
        u64::try_from(stat.st_size).unwrap_or(0)
    };
    let entry = TrashEntry {
        trash_id: id,
        root: root_id.to_owned(),
        original_path: rel.as_str().to_owned(),
        name: rel.file_name().unwrap_or("").to_owned(),
        kind,
        size,
        mtime_ms: stat.st_mtime.saturating_mul(1000) + (stat.st_mtime_nsec / 1_000_000) as i64,
        deleted_ms: now_ms(),
        deleted_by: deleted_by.to_owned(),
    };
    if let Err(err) = write_trash_meta(root, &entry) {
        let _ = root.rename_internal(&payload, rel, true);
        return Err(err);
    }
    Ok(entry)
}

/// List trash entries, newest first, omitting records whose payload is missing.
pub fn list_trash(root: &Root) -> io::Result<Vec<TrashEntry>> {
    let trash = SafeRel::parse(TRASH_DIR).expect("constant path");
    let entries = match root.read_dir_internal(&trash) {
        Ok(entries) => entries,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(err),
    };
    let mut out = Vec::new();
    for raw in entries {
        let Some(name) = raw.name_str() else {
            continue;
        };
        let Some(id) = name.strip_suffix(".json") else {
            continue;
        };
        if id.ends_with(".tmp") {
            continue;
        }
        let Ok(entry) = read_trash_meta(root, id) else {
            continue;
        };
        if root
            .stat_internal(&trash_payload_rel(id))
            .map(|_| true)
            .unwrap_or(false)
        {
            out.push(entry);
        }
    }
    out.sort_by(|a, b| {
        b.deleted_ms
            .cmp(&a.deleted_ms)
            .then_with(|| a.trash_id.cmp(&b.trash_id))
    });
    Ok(out)
}

fn ensure_parent_dirs(root: &Root, rel: &SafeRel) -> io::Result<()> {
    let mut current = SafeRel::root();
    let components: Vec<&str> = rel.components().collect();
    for component in components.iter().take(components.len().saturating_sub(1)) {
        let name = SafeName::parse(component).map_err(path_error)?;
        current = current.join_name(&name).map_err(path_error)?;
        match root.stat(&current) {
            Ok(stat) if FileType::from_raw_mode(stat.st_mode) == FileType::Directory => {}
            Ok(_) => {
                return Err(io::Error::new(
                    io::ErrorKind::NotADirectory,
                    "parent is not a directory",
                ))
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                root.mkdir_mode(&current, 0o700)?;
            }
            Err(err) => return Err(err),
        }
    }
    Ok(())
}

/// Restore a trash entry to its original path using a conflict policy.
pub fn restore(root: &Root, id: &str, policy: ConflictPolicy) -> io::Result<Entry> {
    let entry = read_trash_meta(root, id)?;
    let original = SafeRel::parse(&entry.original_path).map_err(path_error)?;
    if is_denied(&original) {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "original path is deny-listed",
        ));
    }
    ensure_parent_dirs(root, &original)?;
    let parent = original.parent().unwrap_or_else(SafeRel::root);
    let name = SafeName::parse(original.file_name().unwrap_or("")).map_err(path_error)?;
    let (dest, no_replace) = resolve_destination(root, &parent, &name, policy)?;
    let payload = trash_payload_rel(id);
    root.rename_internal(&payload, &dest, no_replace)?;
    if let Some(parent) = dest.parent() {
        root.sync_dir(&parent)?;
    }
    root.sync_dir(&parent)?;
    root.unlink_internal(&trash_meta_rel(id))?;
    root.sync_dir_internal(&SafeRel::parse(TRASH_DIR).expect("constant path"))?;
    stat_entry(root, &dest)
}

/// Permanently delete every payload and metadata record in the trash.
pub fn empty_trash(root: &Root) -> io::Result<usize> {
    let trash = SafeRel::parse(TRASH_DIR).expect("constant path");
    let entries = match root.read_dir_internal(&trash) {
        Ok(entries) => entries,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(0),
        Err(err) => return Err(err),
    };
    let mut removed = 0usize;
    for raw in entries {
        let Some(name) = raw.name_str() else {
            continue;
        };
        if name.ends_with(".json.tmp") {
            let _ = root
                .unlink_internal(&SafeRel::parse(&format!("{TRASH_DIR}/{name}")).expect("safe"));
            continue;
        }
        if let Some(id) = name.strip_suffix(".json") {
            let payload = trash_payload_rel(id);
            match remove_tree_with(root, &payload, true) {
                Ok(()) => removed += 1,
                Err(err) if err.kind() == io::ErrorKind::NotFound => {}
                Err(err) => return Err(err),
            }
            let _ = root.unlink_internal(&trash_meta_rel(id));
        }
    }
    root.sync_dir_internal(&trash)?;
    Ok(removed)
}

fn remove_tree_with(root: &Root, rel: &SafeRel, internal: bool) -> io::Result<()> {
    let stat = if internal {
        root.stat_internal(rel)?
    } else {
        root.stat(rel)?
    };
    if FileType::from_raw_mode(stat.st_mode) != FileType::Directory {
        return if internal {
            root.unlink_internal(rel)
        } else {
            root.unlink_file(rel)
        };
    }
    let entries = if internal {
        root.read_dir_internal(rel)?
    } else {
        root.read_dir(rel)?
    };
    for entry in entries {
        let name = entry.name_str().ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidData, "cannot delete a non-UTF-8 name")
        })?;
        let name = SafeName::parse(name).map_err(path_error)?;
        let child = rel.join_name(&name).map_err(path_error)?;
        remove_tree_with(root, &child, internal)?;
    }
    if internal {
        root.remove_dir_internal(rel)
    } else {
        root.remove_dir(rel)
    }
}

/// Permanently remove a file or directory tree.
pub fn remove_tree(root: &Root, rel: &SafeRel) -> io::Result<()> {
    if rel.is_root() {
        return Err(invalid("cannot delete the root"));
    }
    remove_tree_with(root, rel, false)?;
    if let Some(parent) = rel.parent() {
        root.sync_dir(&parent)?;
    }
    Ok(())
}

/// Delete an entry, either to trash (default) or permanently.
pub fn delete(
    root: &Root,
    root_id: &str,
    rel: &SafeRel,
    permanent: bool,
    deleted_by: &str,
) -> io::Result<DeleteResult> {
    if permanent {
        remove_tree(root, rel)?;
        Ok(DeleteResult {
            permanent: true,
            trashed: None,
        })
    } else {
        let entry = trash(root, root_id, rel, deleted_by)?;
        Ok(DeleteResult {
            permanent: false,
            trashed: Some(entry),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::ffi::OsStringExt;
    use std::os::unix::fs::symlink;

    fn setup() -> (tempfile::TempDir, Root) {
        let dir = tempfile::tempdir().unwrap();
        let root = Root::open_path(dir.path()).unwrap();
        (dir, root)
    }

    fn write(path: &std::path::Path, bytes: &[u8]) {
        std::fs::write(path, bytes).unwrap();
    }

    fn rel(s: &str) -> SafeRel {
        SafeRel::parse(s).unwrap()
    }

    fn name(s: &str) -> SafeName {
        SafeName::parse(s).unwrap()
    }

    #[test]
    fn list_sorts_pages_and_skips() {
        let (dir, root) = setup();
        write(&dir.path().join("b.txt"), b"bb");
        write(&dir.path().join("a.txt"), b"a");
        std::fs::create_dir(dir.path().join("c_dir")).unwrap();
        write(&dir.path().join(".hidden"), b"h");
        std::fs::create_dir(dir.path().join(".ssh")).unwrap();
        write(&dir.path().join(".ssh/id"), b"secret");
        let non_utf8 = std::ffi::OsString::from_vec(vec![0x66, 0xff, 0x66]);
        write(&dir.path().join(&non_utf8), b"bad");

        let page = list(&root, &SafeRel::root(), &ListOptions::default()).unwrap();
        let names: Vec<&str> = page.entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["c_dir", "a.txt", "b.txt"]);
        assert_eq!(page.entries[0].size, 0);
        assert_eq!(page.skipped_count, 1);
        assert!(page.next_cursor.is_none());

        let mut opts = ListOptions {
            dirs_first: false,
            limit: 2,
            ..Default::default()
        };
        let first = list(&root, &SafeRel::root(), &opts).unwrap();
        assert_eq!(first.entries.len(), 2);
        assert!(first.next_cursor.is_some());
        assert_ne!(first.next_cursor.as_deref(), Some("2"));
        opts.cursor = first.next_cursor.clone();
        let second = list(&root, &SafeRel::root(), &opts).unwrap();
        assert_eq!(second.entries.len(), 1);
        assert!(second.next_cursor.is_none());

        let hidden = list(
            &root,
            &SafeRel::root(),
            &ListOptions {
                show_hidden: true,
                ..Default::default()
            },
        )
        .unwrap();
        let names: Vec<&str> = hidden.entries.iter().map(|e| e.name.as_str()).collect();
        assert!(names.contains(&".hidden"));
        assert!(!names.contains(&".ssh"));
    }

    #[test]
    fn stat_reports_symlink_without_following() {
        let (dir, root) = setup();
        write(&dir.path().join("target"), b"data");
        symlink("target", dir.path().join("link")).unwrap();
        let entry = stat(&root, &rel("link")).unwrap();
        assert_eq!(entry.kind, EntryKind::Symlink);
        assert_eq!(stat(&root, &rel("target")).unwrap().kind, EntryKind::File);
    }

    #[test]
    fn mkdir_is_idempotent_and_rejects_files() {
        let (dir, root) = setup();
        let first = mkdir(&root, &rel("newdir")).unwrap();
        assert_eq!(first.kind, EntryKind::Dir);
        let again = mkdir(&root, &rel("newdir")).unwrap();
        assert_eq!(again, first);
        write(&dir.path().join("file"), b"x");
        assert_eq!(
            mkdir(&root, &rel("file")).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
    }

    #[test]
    fn rename_conflict_policies() {
        let (dir, root) = setup();
        write(&dir.path().join("a.txt"), b"a");
        write(&dir.path().join("b.txt"), b"b");
        write(&dir.path().join("c.txt"), b"c");

        let renamed = rename(
            &root,
            &rel("a.txt"),
            &name("a2.txt"),
            ConflictPolicy::Reject,
        )
        .unwrap();
        assert_eq!(renamed.name, "a2.txt");

        let alt = rename(&root, &rel("b.txt"), &name("c.txt"), ConflictPolicy::Rename).unwrap();
        assert_eq!(alt.name, "c (1).txt");

        let overwritten = rename(
            &root,
            &rel("a2.txt"),
            &name("c.txt"),
            ConflictPolicy::Overwrite,
        )
        .unwrap();
        assert_eq!(overwritten.name, "c.txt");
        assert_eq!(std::fs::read(dir.path().join("c.txt")).unwrap(), b"a");
        assert!(SafeName::parse("..").is_err());
    }

    #[test]
    fn copy_file_and_conflicts() {
        let (dir, root) = setup();
        write(&dir.path().join("src.bin"), b"hello world");
        std::fs::create_dir(dir.path().join("dest")).unwrap();

        let copied =
            copy_file(&root, &rel("src.bin"), &rel("dest"), ConflictPolicy::Reject).unwrap();
        assert_eq!(copied.path, "dest/src.bin");
        assert_eq!(
            std::fs::read(dir.path().join("dest/src.bin")).unwrap(),
            b"hello world"
        );

        let alt = copy_file(&root, &rel("src.bin"), &rel("dest"), ConflictPolicy::Rename).unwrap();
        assert_eq!(alt.name, "src (1).bin");

        let over = copy_file(
            &root,
            &rel("src.bin"),
            &rel("dest"),
            ConflictPolicy::Overwrite,
        )
        .unwrap();
        assert_eq!(over.name, "src.bin");

        symlink(dir.path().join("src.bin"), dir.path().join("link.bin")).unwrap();
        assert!(copy_file(
            &root,
            &rel("link.bin"),
            &rel("dest"),
            ConflictPolicy::Reject
        )
        .is_err());
    }

    #[test]
    fn copy_between_roots_and_move_verifies() {
        let (src_dir, src_root) = setup();
        let (dst_dir, dst_root) = setup();
        write(&src_dir.path().join("move.bin"), b"payload");
        let moved = move_between(
            &src_root,
            &rel("move.bin"),
            &dst_root,
            &SafeRel::root(),
            ConflictPolicy::Reject,
        )
        .unwrap();
        assert_eq!(moved.name, "move.bin");
        assert!(!src_dir.path().join("move.bin").exists());
        assert_eq!(
            std::fs::read(dst_dir.path().join("move.bin")).unwrap(),
            b"payload"
        );
    }

    #[test]
    fn move_within_root() {
        let (dir, root) = setup();
        write(&dir.path().join("m"), b"m");
        std::fs::create_dir(dir.path().join("d")).unwrap();
        let moved = move_path(&root, &rel("m"), &rel("d"), ConflictPolicy::Reject).unwrap();
        assert_eq!(moved.path, "d/m");
        assert!(!dir.path().join("m").exists());
        assert_eq!(
            move_path(&root, &rel("d/m"), &rel("d"), ConflictPolicy::Reject)
                .unwrap()
                .path,
            "d/m"
        );
    }

    #[test]
    fn trash_restore_and_empty() {
        let (dir, root) = setup();
        write(&dir.path().join("gone.txt"), b"bye");
        let entry = trash(&root, "home", &rel("gone.txt"), "device-a").unwrap();
        assert_eq!(entry.original_path, "gone.txt");
        assert_eq!(entry.root, "home");
        assert_eq!(entry.deleted_by, "device-a");
        assert!((22..=64).contains(&entry.trash_id.len()));
        assert!(entry
            .trash_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
        assert!(!dir.path().join("gone.txt").exists());
        assert_eq!(list_trash(&root).unwrap().len(), 1);

        let restored = restore(&root, &entry.trash_id, ConflictPolicy::Reject).unwrap();
        assert_eq!(restored.name, "gone.txt");
        assert_eq!(std::fs::read(dir.path().join("gone.txt")).unwrap(), b"bye");
        assert!(list_trash(&root).unwrap().is_empty());

        trash(&root, "home", &rel("gone.txt"), "device-a").unwrap();
        assert_eq!(empty_trash(&root).unwrap(), 1);
        assert!(list_trash(&root).unwrap().is_empty());
        assert!(dir.path().join(".palmpc/trash").is_dir());
    }

    #[test]
    fn permanent_delete_removes_tree_without_following_symlink() {
        let (dir, root) = setup();
        let outside = tempfile::tempdir().unwrap();
        write(&outside.path().join("keep"), b"keep");
        std::fs::create_dir(dir.path().join("tree")).unwrap();
        write(&dir.path().join("tree/a"), b"a");
        std::fs::create_dir(dir.path().join("tree/sub")).unwrap();
        write(&dir.path().join("tree/sub/b"), b"b");
        symlink(outside.path(), dir.path().join("tree/link")).unwrap();

        let result = delete(&root, "home", &rel("tree"), true, "device-a").unwrap();
        assert!(result.permanent);
        assert!(!dir.path().join("tree").exists());
        assert_eq!(std::fs::read(outside.path().join("keep")).unwrap(), b"keep");
    }

    #[test]
    fn hash_checked_reports_size_and_digest() {
        let (dir, root) = setup();
        write(&dir.path().join("a.txt"), b"abc");
        let result = hash_file_checked(&root, &rel("a.txt")).unwrap();
        let mut hasher = Sha256::new();
        hasher.update(b"abc");
        assert_eq!(result.sha256, hex(&hasher.finalize()));
        assert_eq!(result.size, 3);
        assert_eq!(
            result.mtime_ms,
            std::fs::metadata(dir.path().join("a.txt"))
                .unwrap()
                .modified()
                .unwrap()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_millis() as i64
        );
    }

    #[test]
    fn search_finds_nested_and_skips_hidden_and_deny_listed() {
        let (dir, root) = setup();
        std::fs::create_dir(dir.path().join("sub")).unwrap();
        std::fs::create_dir(dir.path().join("alpha-dir")).unwrap();
        write(&dir.path().join("Alpha.txt"), b"a");
        write(&dir.path().join("sub/beta.txt"), b"b");
        write(&dir.path().join(".hidden"), b"h");
        std::fs::create_dir(dir.path().join(".ssh")).unwrap();
        write(&dir.path().join(".ssh/alpha"), b"s");
        let page = search(&root, &SafeRel::root(), "alpha", 100).unwrap();
        assert_eq!(
            page.entries
                .iter()
                .map(|entry| entry.path.as_str())
                .collect::<Vec<_>>(),
            vec!["Alpha.txt", "alpha-dir"]
        );
        assert!(!page.truncated);
    }

    #[test]
    fn search_honours_visit_bound_and_limit() {
        let (dir, root) = setup();
        for index in 0..5 {
            write(&dir.path().join(format!("a{index}")), b"x");
        }
        let page = search_bounded(&root, &SafeRel::root(), "a", 2, 2, 5).unwrap();
        assert!(page.truncated);
        assert_eq!(page.entries.len(), 2);
    }

    #[test]
    fn deny_listed_paths_cannot_be_operated_on() {
        let (dir, root) = setup();
        std::fs::create_dir(dir.path().join(".ssh")).unwrap();
        write(&dir.path().join(".ssh/id"), b"secret");
        assert!(stat(&root, &rel(".ssh/id")).is_err());
        assert!(delete(&root, "home", &rel(".ssh/id"), true, "device-a").is_err());
        assert!(copy_file(
            &root,
            &rel(".ssh/id"),
            &SafeRel::root(),
            ConflictPolicy::Reject
        )
        .is_err());
    }
}
