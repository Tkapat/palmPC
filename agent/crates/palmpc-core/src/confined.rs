//! Confined filesystem access rooted at a directory file descriptor.
//!
//! Every operation is performed relative to the root fd with `openat2` and the
//! `RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS | RESOLVE_NO_XDEV`
//! flags, followed by `*at` syscalls on a confined parent fd. No absolute path
//! is ever assembled from user input.

use std::ffi::OsString;
use std::io;
use std::os::fd::{AsFd, AsRawFd, OwnedFd};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::{Component, Path};

use rustix::fs::{
    self, AtFlags, Dir, FileType, Mode, OFlags, RenameFlags, ResolveFlags, Stat, CWD,
};
use rustix::io::Errno;

use crate::path::SafeRel;

/// Directory prefixes that are never visible through a shared root.
///
/// Matched component-by-component against the root-relative path, so
/// `.ssh` also covers `.ssh/id_ed25519`, but `.sshfoo` is not denied.
pub const DENY_PREFIXES: &[&str] = &[
    ".ssh",
    ".gnupg",
    ".pki",
    ".password-store",
    ".mozilla",
    ".config/google-chrome",
    ".config/chromium",
    ".config/BraveSoftware",
    ".config/microsoft-edge",
    ".config/vivaldi",
    ".config/opera",
    ".local/share/keyrings",
    ".config/palmpc",
    ".local/share/palmpc",
    ".palmpc",
];

/// Convert a rustix errno into a standard I/O error.
pub fn io_err(errno: Errno) -> io::Error {
    io::Error::from_raw_os_error(errno.raw_os_error())
}

fn resolve_flags() -> ResolveFlags {
    ResolveFlags::BENEATH
        | ResolveFlags::NO_SYMLINKS
        | ResolveFlags::NO_MAGICLINKS
        | ResolveFlags::NO_XDEV
}

fn is_denied_components(components: &[&str]) -> bool {
    for prefix in DENY_PREFIXES {
        let prefix_components: Vec<&str> = prefix.split('/').collect();
        if components.len() < prefix_components.len() {
            continue;
        }
        for start in 0..=components.len() - prefix_components.len() {
            if components[start..start + prefix_components.len()] == prefix_components[..] {
                return true;
            }
        }
    }
    false
}

/// Return true when `rel` is inside a deny-listed directory.
pub fn is_denied(rel: &SafeRel) -> bool {
    let components: Vec<&str> = rel.components().collect();
    is_denied_components(&components)
}

/// Return true when an absolute canonical path is inside a deny-listed
/// directory. Used to refuse configuring a deny-listed directory as a root.
fn is_denied_path(path: &Path) -> bool {
    let components: Vec<&[u8]> = path
        .components()
        .filter_map(|component| match component {
            Component::Normal(name) => Some(name.as_bytes()),
            _ => None,
        })
        .collect();
    for prefix in DENY_PREFIXES {
        let prefix_components: Vec<&[u8]> = prefix.split('/').map(str::as_bytes).collect();
        if components.len() < prefix_components.len() {
            continue;
        }
        for start in 0..=components.len() - prefix_components.len() {
            if components[start..start + prefix_components.len()] == prefix_components[..] {
                return true;
            }
        }
    }
    false
}

/// A directory that all filesystem operations are confined to.
#[derive(Debug)]
pub struct Root {
    fd: OwnedFd,
}

/// Raw directory entry, still as bytes so non-UTF-8 names can be skipped by
/// the caller instead of being silently mangled.
#[derive(Debug, Clone)]
pub struct RawDirEntry {
    pub name: OsString,
    pub file_type: FileType,
    pub ino: u64,
}

impl Root {
    /// Open an existing directory as a shared root.
    ///
    /// The canonical path of the opened directory is checked against the
    /// deny-list, so a deny-listed directory cannot be chosen as a root to
    /// bypass visibility rules. The check uses the opened fd via
    /// `/proc/self/fd`, not the caller-supplied path.
    pub fn open_path(path: impl AsRef<Path>) -> io::Result<Self> {
        let fd = fs::openat(
            CWD,
            path.as_ref(),
            OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
            Mode::empty(),
        )
        .map_err(io_err)?;
        let canonical = std::fs::canonicalize(format!("/proc/self/fd/{}", fd.as_raw_fd()))?;
        if is_denied_path(&canonical) {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "root is inside a deny-listed directory",
            ));
        }
        Ok(Self { fd })
    }

    pub fn as_fd(&self) -> impl AsFd + '_ {
        &self.fd
    }

    fn check_allowed(&self, rel: &SafeRel) -> io::Result<()> {
        if is_denied(rel) {
            Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "path is deny-listed",
            ))
        } else {
            Ok(())
        }
    }

    /// Open `rel` beneath the root.
    ///
    /// The final component is never followed, and no component may be a
    /// symlink, a magic link, or cross a mount point.
    pub fn open(&self, rel: &SafeRel, flags: OFlags) -> io::Result<OwnedFd> {
        self.check_allowed(rel)?;
        self.open_unchecked(rel, flags, Mode::empty())
    }

    /// Open `rel` with an explicit creation mode.
    pub fn open_with_mode(&self, rel: &SafeRel, flags: OFlags, mode: Mode) -> io::Result<OwnedFd> {
        self.check_allowed(rel)?;
        self.open_unchecked(rel, flags, mode)
    }

    /// Open a trusted, internally generated path (for example
    /// `.palmpc/trash`). Deny-list checks are intentionally skipped; callers
    /// must only pass compile-time constants or validated names.
    pub(crate) fn open_internal(&self, rel: &str, flags: OFlags) -> io::Result<OwnedFd> {
        let safe = SafeRel::parse(rel).map_err(|err| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("bad internal path: {err}"),
            )
        })?;
        self.open_unchecked(&safe, flags, Mode::empty())
    }

    /// Open a trusted internal path with an explicit creation mode.
    pub(crate) fn open_internal_with_mode(
        &self,
        rel: &str,
        flags: OFlags,
        mode: Mode,
    ) -> io::Result<OwnedFd> {
        let safe = SafeRel::parse(rel).map_err(|err| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("bad internal path: {err}"),
            )
        })?;
        self.open_unchecked(&safe, flags, mode)
    }

    fn open_unchecked(&self, rel: &SafeRel, flags: OFlags, mode: Mode) -> io::Result<OwnedFd> {
        let path = if rel.is_root() { "." } else { rel.as_str() };
        fs::openat2(
            &self.fd,
            path,
            flags | OFlags::CLOEXEC | OFlags::NOFOLLOW,
            mode,
            resolve_flags(),
        )
        .map_err(io_err)
    }

    pub fn open_dir(&self, rel: &SafeRel) -> io::Result<OwnedFd> {
        self.open(rel, OFlags::RDONLY | OFlags::DIRECTORY)
    }

    pub fn open_file(&self, rel: &SafeRel) -> io::Result<OwnedFd> {
        self.open(rel, OFlags::RDONLY)
    }

    /// Split into a confined parent directory fd plus the final name.
    fn parent_and_name<'a>(&self, rel: &'a SafeRel) -> io::Result<(OwnedFd, &'a str)> {
        let name = rel.file_name().ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidInput, "the root has no file name")
        })?;
        let parent = rel.parent().expect("non-root path has a parent");
        let fd = self.open_unchecked(&parent, OFlags::RDONLY | OFlags::DIRECTORY, Mode::empty())?;
        Ok((fd, name))
    }

    /// `fstat`-style metadata for `rel`; the final component is not followed.
    pub fn stat(&self, rel: &SafeRel) -> io::Result<Stat> {
        self.check_allowed(rel)?;
        self.stat_unchecked(rel)
    }

    /// `stat` for a trusted internal path.
    pub(crate) fn stat_internal(&self, rel: &SafeRel) -> io::Result<Stat> {
        self.stat_unchecked(rel)
    }

    fn stat_unchecked(&self, rel: &SafeRel) -> io::Result<Stat> {
        if rel.is_root() {
            return fs::fstat(&self.fd).map_err(io_err);
        }
        let (parent, name) = self.parent_and_name(rel)?;
        fs::statat(&parent, name, AtFlags::SYMLINK_NOFOLLOW).map_err(io_err)
    }

    /// List a directory without following any symlinks.
    pub fn read_dir(&self, rel: &SafeRel) -> io::Result<Vec<RawDirEntry>> {
        let fd = self.open_dir(rel)?;
        read_dir_fd(&fd)
    }

    /// List a trusted internal directory.
    pub(crate) fn read_dir_internal(&self, rel: &SafeRel) -> io::Result<Vec<RawDirEntry>> {
        let fd = self.open_internal(rel.as_str(), OFlags::RDONLY | OFlags::DIRECTORY)?;
        read_dir_fd(&fd)
    }

    /// Create one directory. The parent must already exist.
    pub fn mkdir(&self, rel: &SafeRel) -> io::Result<()> {
        self.check_allowed(rel)?;
        let (parent, name) = self.parent_and_name(rel)?;
        fs::mkdirat(&parent, name, Mode::from_raw_mode(0o755)).map_err(io_err)
    }

    /// Create `rel` and any missing parents, confined at every step.
    pub fn mkdir_all(&self, rel: &SafeRel) -> io::Result<()> {
        self.check_allowed(rel)?;
        let mut current = SafeRel::root();
        for component in rel.components() {
            let name = crate::path::SafeName::parse(component).expect("SafeRel component is valid");
            let next = current
                .join_name(&name)
                .expect("component already validated");
            match self.open_dir(&next) {
                Ok(_) => {}
                Err(err) if err.kind() == io::ErrorKind::NotFound => {
                    self.mkdir(&next)?;
                }
                Err(err) => return Err(err),
            }
            current = next;
        }
        Ok(())
    }

    /// Create one directory with an explicit mode.
    pub(crate) fn mkdir_mode(&self, rel: &SafeRel, mode: u32) -> io::Result<()> {
        self.check_allowed(rel)?;
        let (parent, name) = self.parent_and_name(rel)?;
        fs::mkdirat(&parent, name, Mode::from_raw_mode(mode)).map_err(io_err)
    }

    /// Read a symlink target without following it.
    pub(crate) fn read_link(&self, rel: &SafeRel) -> io::Result<OsString> {
        self.check_allowed(rel)?;
        let (parent, name) = self.parent_and_name(rel)?;
        let target = fs::readlinkat(&parent, name, Vec::new()).map_err(io_err)?;
        Ok(OsString::from_vec(target.into_bytes()))
    }

    /// Create a symlink at `rel` pointing to `target`.
    pub(crate) fn symlink(&self, target: &Path, rel: &SafeRel) -> io::Result<()> {
        self.check_allowed(rel)?;
        let (parent, name) = self.parent_and_name(rel)?;
        fs::symlinkat(target, &parent, name).map_err(io_err)
    }

    /// Create one trusted internal directory.
    pub(crate) fn mkdir_internal(&self, rel: &SafeRel) -> io::Result<()> {
        let (parent, name) = self.parent_and_name(rel)?;
        fs::mkdirat(&parent, name, Mode::from_raw_mode(0o700)).map_err(io_err)
    }

    /// Create a trusted internal directory tree.
    pub(crate) fn mkdir_all_internal(&self, rel: &SafeRel) -> io::Result<()> {
        let mut current = SafeRel::root();
        for component in rel.components() {
            let name = crate::path::SafeName::parse(component).expect("SafeRel component is valid");
            let next = current
                .join_name(&name)
                .expect("component already validated");
            match self.open_internal(next.as_str(), OFlags::RDONLY | OFlags::DIRECTORY) {
                Ok(_) => {}
                Err(err) if err.kind() == io::ErrorKind::NotFound => {
                    self.mkdir_internal(&next)?;
                }
                Err(err) => return Err(err),
            }
            current = next;
        }
        Ok(())
    }

    /// Rename `src` to `dst`, optionally refusing to replace an existing `dst`.
    pub fn rename(&self, src: &SafeRel, dst: &SafeRel, no_replace: bool) -> io::Result<()> {
        self.check_allowed(src)?;
        self.check_allowed(dst)?;
        self.rename_unchecked(src, dst, no_replace)
    }

    /// Rename a trusted internal path (for example moving an entry into the
    /// trash). Deny-list checks are skipped.
    pub(crate) fn rename_internal(
        &self,
        src: &SafeRel,
        dst: &SafeRel,
        no_replace: bool,
    ) -> io::Result<()> {
        self.rename_unchecked(src, dst, no_replace)
    }

    fn rename_unchecked(&self, src: &SafeRel, dst: &SafeRel, no_replace: bool) -> io::Result<()> {
        let (src_parent, src_name) = self.parent_and_name(src)?;
        let (dst_parent, dst_name) = self.parent_and_name(dst)?;
        if no_replace {
            fs::renameat_with(
                &src_parent,
                src_name,
                &dst_parent,
                dst_name,
                RenameFlags::NOREPLACE,
            )
            .map_err(io_err)
        } else {
            fs::renameat(&src_parent, src_name, &dst_parent, dst_name).map_err(io_err)
        }
    }

    /// Unlink a non-directory entry (including symlinks, which are not followed).
    pub fn unlink_file(&self, rel: &SafeRel) -> io::Result<()> {
        self.check_allowed(rel)?;
        self.unlink_unchecked(rel, AtFlags::empty())
    }

    /// Unlink a trusted internal non-directory path.
    pub(crate) fn unlink_internal(&self, rel: &SafeRel) -> io::Result<()> {
        self.unlink_unchecked(rel, AtFlags::empty())
    }

    fn unlink_unchecked(&self, rel: &SafeRel, flags: AtFlags) -> io::Result<()> {
        let (parent, name) = self.parent_and_name(rel)?;
        fs::unlinkat(&parent, name, flags).map_err(io_err)
    }

    /// Remove an empty directory.
    pub fn remove_dir(&self, rel: &SafeRel) -> io::Result<()> {
        self.check_allowed(rel)?;
        self.unlink_unchecked(rel, AtFlags::REMOVEDIR)
    }

    /// Remove a trusted internal empty directory.
    pub(crate) fn remove_dir_internal(&self, rel: &SafeRel) -> io::Result<()> {
        self.unlink_unchecked(rel, AtFlags::REMOVEDIR)
    }

    /// `fsync` a directory so a rename/unlink is durable.
    pub fn sync_dir(&self, rel: &SafeRel) -> io::Result<()> {
        let fd = self.open_dir(rel)?;
        fs::fsync(&fd).map_err(io_err)
    }

    /// `fsync` a trusted internal directory.
    pub(crate) fn sync_dir_internal(&self, rel: &SafeRel) -> io::Result<()> {
        let fd = self.open_internal(rel.as_str(), OFlags::RDONLY | OFlags::DIRECTORY)?;
        fs::fsync(&fd).map_err(io_err)
    }

    /// `fsync` a regular file by path (opened confined and read-only).
    pub fn sync_file(&self, rel: &SafeRel) -> io::Result<()> {
        let fd = self.open_file(rel)?;
        fs::fsync(&fd).map_err(io_err)
    }
}

fn read_dir_fd(fd: &OwnedFd) -> io::Result<Vec<RawDirEntry>> {
    let dir = Dir::read_from(fd).map_err(io_err)?;
    let mut entries = Vec::new();
    for entry in dir {
        let entry = entry.map_err(io_err)?;
        let name = entry.file_name();
        if name == c"." || name == c".." {
            continue;
        }
        entries.push(RawDirEntry {
            name: OsString::from_vec(name.to_bytes().to_vec()),
            file_type: entry.file_type(),
            ino: entry.ino(),
        });
    }
    Ok(entries)
}

impl RawDirEntry {
    /// Convert a raw name to UTF-8, returning `None` for non-UTF-8 names.
    pub fn name_str(&self) -> Option<&str> {
        self.name.to_str()
    }

    pub fn is_dir(&self) -> bool {
        self.file_type == FileType::Directory
    }

    pub fn is_file(&self) -> bool {
        self.file_type == FileType::RegularFile
    }

    pub fn is_symlink(&self) -> bool {
        self.file_type == FileType::Symlink
    }

    pub fn raw_name_bytes(&self) -> &[u8] {
        self.name.as_bytes()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::os::unix::fs::symlink;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::thread;

    fn rel(s: &str) -> SafeRel {
        SafeRel::parse(s).unwrap()
    }

    fn write_file(path: &Path, bytes: &[u8]) {
        let mut file = std::fs::File::create(path).unwrap();
        file.write_all(bytes).unwrap();
    }

    #[test]
    fn deny_list_matches_component_prefixes() {
        assert!(is_denied(&rel(".ssh")));
        assert!(is_denied(&rel(".ssh/id_ed25519")));
        assert!(is_denied(&rel("home/.gnupg/private-keys-v1.d/x")));
        assert!(is_denied(&rel(".palmpc/trash")));
        assert!(is_denied(&rel(".local/share/keyrings/login.keyring")));
        assert!(is_denied(&rel(".config/google-chrome/Default")));
        assert!(!is_denied(&rel(".sshfoo")));
        assert!(is_denied(&rel("a/.ssh")));
        assert!(is_denied(&rel("x/.local/share/keyrings/y")));
        assert!(!is_denied(&rel("normal/file.txt")));
    }

    #[test]
    fn symlink_escape_is_rejected() {
        let root_dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        write_file(&outside.path().join("secret"), b"outside");

        symlink(outside.path(), root_dir.path().join("link_dir")).unwrap();
        symlink(
            outside.path().join("secret"),
            root_dir.path().join("link_file"),
        )
        .unwrap();

        let root = Root::open_path(root_dir.path()).unwrap();
        assert!(root.open_file(&rel("link_dir/secret")).is_err());
        assert!(root.open_file(&rel("link_file")).is_err());
        assert!(root.stat(&rel("link_file")).unwrap().st_mode & 0o170000 == 0o120000);

        let entries = root.read_dir(&SafeRel::root()).unwrap();
        let link = entries
            .iter()
            .find(|e| e.name_str() == Some("link_file"))
            .unwrap();
        assert!(link.is_symlink());
    }

    #[test]
    fn parent_and_absolute_paths_are_rejected_by_kernel() {
        let root_dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        write_file(&outside.path().join("secret"), b"outside");
        let root = Root::open_path(root_dir.path()).unwrap();

        // SafeRel refuses these before the syscall.
        assert!(SafeRel::parse("../secret").is_err());
        assert!(SafeRel::parse("/etc/passwd").is_err());

        // Defence in depth: even the internal escape hatch cannot escape.
        assert!(root.open_internal("../secret", OFlags::RDONLY).is_err());
        assert!(root.open_internal("/etc/passwd", OFlags::RDONLY).is_err());
    }

    #[test]
    fn deny_listed_directories_cannot_be_roots() {
        let base = tempfile::tempdir().unwrap();
        for denied in [
            ".ssh",
            ".palmpc",
            ".local/share/keyrings",
            ".config/google-chrome/Default",
        ] {
            let path = base.path().join(denied);
            std::fs::create_dir_all(&path).unwrap();
            let err = Root::open_path(&path).expect_err("deny-listed root must be refused");
            assert_eq!(err.kind(), io::ErrorKind::PermissionDenied, "{denied}");
        }

        let allowed = base.path().join(".sshfoo");
        std::fs::create_dir(&allowed).unwrap();
        assert!(Root::open_path(&allowed).is_ok());

        let target = base.path().join(".gnupg");
        std::fs::create_dir(&target).unwrap();
        let link = base.path().join("innocent");
        symlink(&target, &link).unwrap();
        assert!(
            Root::open_path(&link).is_err(),
            "symlinked deny-listed root"
        );
    }

    #[test]
    fn deny_listed_paths_are_invisible() {
        let root_dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(root_dir.path().join(".ssh")).unwrap();
        write_file(&root_dir.path().join(".ssh/id_ed25519"), b"secret");
        let root = Root::open_path(root_dir.path()).unwrap();
        assert!(root.open_file(&rel(".ssh/id_ed25519")).is_err());
        assert!(root.stat(&rel(".ssh")).is_err());
        assert!(root.read_dir(&rel(".ssh")).is_err());
    }

    #[test]
    fn race_swap_dir_to_symlink_never_escapes() {
        let root_dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        write_file(&outside.path().join("f"), b"outside");
        std::fs::create_dir(root_dir.path().join("d")).unwrap();
        write_file(&root_dir.path().join("d/f"), b"inside");

        let root = Arc::new(Root::open_path(root_dir.path()).unwrap());
        let stop = Arc::new(AtomicBool::new(false));

        let racer = {
            let root_path = root_dir.path().to_path_buf();
            let outside_path = outside.path().to_path_buf();
            let stop = Arc::clone(&stop);
            thread::spawn(move || {
                while !stop.load(Ordering::Relaxed) {
                    let _ = std::fs::rename(root_path.join("d"), root_path.join("d_real"));
                    let _ = symlink(&outside_path, root_path.join("d"));
                    let _ = std::fs::remove_file(root_path.join("d"));
                    let _ = std::fs::rename(root_path.join("d_real"), root_path.join("d"));
                }
            })
        };

        let mut successes = 0usize;
        for _ in 0..20_000 {
            if let Ok(fd) = root.open_file(&rel("d/f")) {
                let mut file = std::fs::File::from(fd);
                let mut buf = Vec::new();
                file.read_to_end(&mut buf).unwrap();
                assert_eq!(buf, b"inside", "race allowed escape to outside file");
                successes += 1;
            }
        }
        stop.store(true, Ordering::Relaxed);
        racer.join().unwrap();
        assert!(successes > 0, "test did not exercise the successful path");
    }

    fn mount_crossing_body() {
        let root_dir = tempfile::tempdir().unwrap();
        let root = Root::open_path(root_dir.path()).unwrap();
        write_file(&root_dir.path().join("normal"), b"inside");
        std::fs::create_dir(root_dir.path().join("mnt")).unwrap();

        rustix::mount::mount(
            "tmpfs",
            root_dir.path().join("mnt"),
            "tmpfs",
            rustix::mount::MountFlags::empty(),
            None,
        )
        .expect("tmpfs mount inside user namespace");

        write_file(&root_dir.path().join("mnt/secret"), b"mounted");

        assert_eq!(
            std::fs::read(root_dir.path().join("mnt/secret")).unwrap(),
            b"mounted"
        );
        assert!(root.open_file(&rel("normal")).is_ok());
        let err = root
            .open_file(&rel("mnt/secret"))
            .expect_err("mount crossing must be refused");
        assert_eq!(
            err.raw_os_error(),
            Some(rustix::io::Errno::XDEV.raw_os_error())
        );

        rustix::mount::unmount(
            root_dir.path().join("mnt"),
            rustix::mount::UnmountFlags::empty(),
        )
        .unwrap();
    }

    #[test]
    fn mount_crossing_is_rejected() {
        if std::env::var_os("PALMPC_MOUNT_TEST_CHILD").is_some() {
            mount_crossing_body();
            return;
        }

        let exe = std::env::current_exe().unwrap();
        let test_name = "confined::tests::mount_crossing_is_rejected";
        let status = std::process::Command::new("unshare")
            .args([
                "-rm",
                "--",
                exe.to_str().unwrap(),
                "--exact",
                test_name,
                "--nocapture",
            ])
            .env("PALMPC_MOUNT_TEST_CHILD", "1")
            .status();
        match status {
            Ok(status) => assert!(status.success(), "mount test failed in user namespace"),
            Err(err) => {
                eprintln!("skipping mount crossing test: could not run unshare: {err}");
            }
        }
    }
}
