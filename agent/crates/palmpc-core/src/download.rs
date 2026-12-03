//! Download planning and streaming.
//!
//! The file is opened exactly once and all metadata comes from `fstat` on that
//! descriptor, so a concurrent rename/replace of the path cannot change the
//! bytes or ETag of an in-flight download.

use std::fmt;
use std::fs::File;
use std::io::{self, Read};
use std::os::unix::fs::FileExt;

use rustix::fs::FileType;
use sha2::{Digest, Sha256};

use crate::confined::{io_err, Root};
use crate::path::SafeRel;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RangeError {
    Malformed,
    MultipleRanges,
    Unsatisfiable,
}

impl fmt::Display for RangeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RangeError::Malformed => f.write_str("malformed Range header"),
            RangeError::MultipleRanges => f.write_str("multiple ranges are not supported"),
            RangeError::Unsatisfiable => f.write_str("range is not satisfiable"),
        }
    }
}

impl std::error::Error for RangeError {}

/// Inclusive byte range.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ByteRange {
    pub start: u64,
    pub end: u64,
}

impl ByteRange {
    pub fn len(&self) -> u64 {
        self.end - self.start + 1
    }

    pub fn is_empty(&self) -> bool {
        false
    }
}

/// What the HTTP layer should send for a download request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DownloadPlan {
    Full {
        offset: u64,
        length: u64,
    },
    Partial {
        range: ByteRange,
        offset: u64,
        length: u64,
    },
    NotSatisfiable {
        size: u64,
    },
}

impl DownloadPlan {
    pub fn offset(&self) -> u64 {
        match self {
            DownloadPlan::Full { offset, .. } => *offset,
            DownloadPlan::Partial { offset, .. } => *offset,
            DownloadPlan::NotSatisfiable { .. } => 0,
        }
    }

    pub fn length(&self) -> u64 {
        match self {
            DownloadPlan::Full { length, .. } => *length,
            DownloadPlan::Partial { length, .. } => *length,
            DownloadPlan::NotSatisfiable { .. } => 0,
        }
    }
}

fn etag_from_stat(stat: &rustix::fs::Stat, size: u64) -> String {
    let mtime_ns = stat
        .st_mtime
        .saturating_mul(1_000_000_000)
        .saturating_add(stat.st_mtime_nsec as i64);
    let ctime_ns = stat
        .st_ctime
        .saturating_mul(1_000_000_000)
        .saturating_add(stat.st_ctime_nsec as i64);
    let mut hasher = Sha256::new();
    hasher.update(b"palmpc-etag-v1");
    hasher.update(stat.st_dev.to_be_bytes());
    hasher.update(stat.st_ino.to_be_bytes());
    hasher.update(size.to_be_bytes());
    hasher.update(mtime_ns.to_be_bytes());
    hasher.update(ctime_ns.to_be_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(hex, "{byte:02x}");
    }
    format!("\"{hex}\"")
}

/// A download handle pinned to one open file descriptor.
#[derive(Debug)]
pub struct DownloadFile {
    file: File,
    size: u64,
    mtime_ms: i64,
    inode: u64,
    device: u64,
    etag: String,
}

impl DownloadFile {
    /// Open a regular file and capture all metadata from its descriptor.
    pub fn open(root: &Root, rel: &SafeRel) -> io::Result<Self> {
        let fd = root.open_file(rel)?;
        let stat = rustix::fs::fstat(&fd).map_err(io_err)?;
        if FileType::from_raw_mode(stat.st_mode) != FileType::RegularFile {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "only regular files can be downloaded",
            ));
        }
        let size = u64::try_from(stat.st_size)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "negative file size"))?;
        let mtime_ms = stat.st_mtime.saturating_mul(1000) + (stat.st_mtime_nsec / 1_000_000) as i64;
        let etag = etag_from_stat(&stat, size);
        Ok(Self {
            file: File::from(fd),
            size,
            mtime_ms,
            inode: stat.st_ino,
            device: stat.st_dev,
            etag,
        })
    }

    pub fn size(&self) -> u64 {
        self.size
    }

    /// Consume the handle and return the pinned file descriptor.
    pub fn into_file(self) -> File {
        self.file
    }

    pub fn mtime_ms(&self) -> i64 {
        self.mtime_ms
    }

    pub fn inode(&self) -> u64 {
        self.inode
    }

    pub fn device(&self) -> u64 {
        self.device
    }

    /// Strong ETag derived from inode, size and mtime of the open fd.
    pub fn etag(&self) -> &str {
        &self.etag
    }

    /// Decide whether `If-Range` still refers to this representation.
    ///
    /// Only strong ETags are supported. An HTTP-date (or weak ETag) simply
    /// fails to match, which makes the caller send the full body.
    pub fn if_range_matches(&self, value: &str) -> bool {
        let value = value.trim();
        !value.starts_with("W/") && value == self.etag
    }

    /// Resolve `Range`/`If-Range` into a full, partial or 416 response.
    pub fn plan(
        &self,
        range_header: Option<&str>,
        if_range: Option<&str>,
    ) -> Result<DownloadPlan, RangeError> {
        let Some(range_header) = range_header else {
            return Ok(DownloadPlan::Full {
                offset: 0,
                length: self.size,
            });
        };
        if let Some(if_range) = if_range {
            if !self.if_range_matches(if_range) {
                return Ok(DownloadPlan::Full {
                    offset: 0,
                    length: self.size,
                });
            }
        }
        match parse_range(range_header, self.size) {
            Ok(range) => Ok(DownloadPlan::Partial {
                range,
                offset: range.start,
                length: range.len(),
            }),
            Err(RangeError::Unsatisfiable) => Ok(DownloadPlan::NotSatisfiable { size: self.size }),
            Err(err) => Err(err),
        }
    }

    /// Stream `length` bytes starting at `offset` without moving the file
    /// descriptor's shared seek position.
    pub fn stream(&self, offset: u64, length: u64) -> DownloadStream<'_> {
        DownloadStream {
            file: &self.file,
            offset,
            remaining: length,
        }
    }
}

/// Parse a single `bytes=` range against a known size.
pub fn parse_range(header: &str, size: u64) -> Result<ByteRange, RangeError> {
    let header = header.trim();
    let Some(spec) = header
        .strip_prefix("bytes=")
        .or_else(|| header.strip_prefix("Bytes="))
        .or_else(|| header.strip_prefix("BYTES="))
    else {
        return Err(RangeError::Malformed);
    };
    if spec.contains(',') {
        return Err(RangeError::MultipleRanges);
    }
    let spec = spec.trim();
    let (start_s, end_s) = spec.split_once('-').ok_or(RangeError::Malformed)?;
    if start_s.is_empty() {
        let suffix = end_s.parse::<u64>().map_err(|_| RangeError::Malformed)?;
        if suffix == 0 || size == 0 {
            return Err(RangeError::Unsatisfiable);
        }
        let start = size.saturating_sub(suffix);
        return Ok(ByteRange {
            start,
            end: size - 1,
        });
    }
    let start = start_s.parse::<u64>().map_err(|_| RangeError::Malformed)?;
    if size == 0 || start >= size {
        return Err(RangeError::Unsatisfiable);
    }
    let end = if end_s.is_empty() {
        size - 1
    } else {
        end_s.parse::<u64>().map_err(|_| RangeError::Malformed)?
    };
    if end < start {
        return Err(RangeError::Malformed);
    }
    Ok(ByteRange {
        start,
        end: end.min(size - 1),
    })
}

/// Bounded reader over a byte range of an open file.
pub struct DownloadStream<'a> {
    file: &'a File,
    offset: u64,
    remaining: u64,
}

impl Read for DownloadStream<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.remaining == 0 || buf.is_empty() {
            return Ok(0);
        }
        let max = usize::try_from(self.remaining.min(buf.len() as u64)).unwrap_or(buf.len());
        let read = self.file.read_at(&mut buf[..max], self.offset)?;
        if read == 0 {
            return Ok(0);
        }
        self.offset += read as u64;
        self.remaining -= read as u64;
        Ok(read)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn setup(bytes: &[u8]) -> (tempfile::TempDir, Root, DownloadFile) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("file.bin");
        let mut file = std::fs::File::create(&path).unwrap();
        file.write_all(bytes).unwrap();
        let root = Root::open_path(dir.path()).unwrap();
        let rel = SafeRel::parse("file.bin").unwrap();
        let download = DownloadFile::open(&root, &rel).unwrap();
        (dir, root, download)
    }

    fn read_stream(download: &DownloadFile, offset: u64, length: u64) -> Vec<u8> {
        let mut out = Vec::new();
        download
            .stream(offset, length)
            .read_to_end(&mut out)
            .unwrap();
        out
    }

    #[test]
    fn full_download_and_etag() {
        let (_dir, _root, download) = setup(b"0123456789");
        assert_eq!(download.size(), 10);
        assert!(download.etag().starts_with('"'));
        assert!(download.etag().ends_with('"'));
        let plan = download.plan(None, None).unwrap();
        assert_eq!(
            plan,
            DownloadPlan::Full {
                offset: 0,
                length: 10
            }
        );
        assert_eq!(
            read_stream(&download, plan.offset(), plan.length()),
            b"0123456789"
        );
    }

    #[test]
    fn range_forms() {
        assert_eq!(
            parse_range("bytes=0-3", 10).unwrap(),
            ByteRange { start: 0, end: 3 }
        );
        assert_eq!(
            parse_range("bytes=5-", 10).unwrap(),
            ByteRange { start: 5, end: 9 }
        );
        assert_eq!(
            parse_range("bytes=-3", 10).unwrap(),
            ByteRange { start: 7, end: 9 }
        );
        assert_eq!(
            parse_range("bytes=8-100", 10).unwrap(),
            ByteRange { start: 8, end: 9 }
        );
        assert_eq!(
            parse_range("bytes=-100", 10).unwrap(),
            ByteRange { start: 0, end: 9 }
        );
        assert_eq!(
            parse_range("bytes=9-9", 10).unwrap(),
            ByteRange { start: 9, end: 9 }
        );
    }

    #[test]
    fn bad_ranges() {
        assert_eq!(parse_range("items=0-1", 10), Err(RangeError::Malformed));
        assert_eq!(parse_range("bytes=abc", 10), Err(RangeError::Malformed));
        assert_eq!(parse_range("bytes=5-2", 10), Err(RangeError::Malformed));
        assert_eq!(
            parse_range("bytes=0-1,3-4", 10),
            Err(RangeError::MultipleRanges)
        );
        assert_eq!(parse_range("bytes=10-", 10), Err(RangeError::Unsatisfiable));
        assert_eq!(parse_range("bytes=-0", 10), Err(RangeError::Unsatisfiable));
        assert_eq!(parse_range("bytes=0-", 0), Err(RangeError::Unsatisfiable));
    }

    #[test]
    fn if_range_etag_matching() {
        let (_dir, _root, download) = setup(b"abcdefghij");
        let etag = download.etag().to_owned();
        let plan = download.plan(Some("bytes=2-4"), Some(&etag)).unwrap();
        assert_eq!(
            plan,
            DownloadPlan::Partial {
                range: ByteRange { start: 2, end: 4 },
                offset: 2,
                length: 3
            }
        );
        assert_eq!(read_stream(&download, plan.offset(), plan.length()), b"cde");

        let plan = download
            .plan(Some("bytes=2-4"), Some("\"stale-etag\""))
            .unwrap();
        assert_eq!(
            plan,
            DownloadPlan::Full {
                offset: 0,
                length: 10
            }
        );

        let plan = download
            .plan(Some("bytes=2-4"), Some("W/\"weak\""))
            .unwrap();
        assert_eq!(plan.length(), 10);
    }

    #[test]
    fn unsatisfiable_range_is_reported() {
        let (_dir, _root, download) = setup(b"abc");
        let plan = download.plan(Some("bytes=9-"), None).unwrap();
        assert_eq!(plan, DownloadPlan::NotSatisfiable { size: 3 });
    }

    #[test]
    fn open_once_ignores_later_path_replacement() {
        let (dir, root, download) = setup(b"original");
        std::fs::rename(dir.path().join("file.bin"), dir.path().join("old.bin")).unwrap();
        std::fs::write(dir.path().join("file.bin"), b"new-file").unwrap();

        let plan = download.plan(None, None).unwrap();
        assert_eq!(plan.length(), 8);
        assert_eq!(read_stream(&download, 0, plan.length()), b"original");

        let rel = SafeRel::parse("file.bin").unwrap();
        let fresh = DownloadFile::open(&root, &rel).unwrap();
        assert_ne!(fresh.etag(), download.etag());
    }

    #[test]
    fn empty_file_and_non_regular_rejected() {
        let (_dir, _root, download) = setup(b"");
        assert_eq!(
            download.plan(None, None).unwrap(),
            DownloadPlan::Full {
                offset: 0,
                length: 0
            }
        );
        assert_eq!(
            download.plan(Some("bytes=0-"), None).unwrap(),
            DownloadPlan::NotSatisfiable { size: 0 }
        );

        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("sub")).unwrap();
        let root = Root::open_path(dir.path()).unwrap();
        assert!(DownloadFile::open(&root, &SafeRel::parse("sub").unwrap()).is_err());
    }

    #[test]
    fn etag_is_stable_for_same_fd_metadata_and_changes_with_content() {
        let (dir, root, first) = setup(b"same");
        let rel = SafeRel::parse("file.bin").unwrap();
        let again = DownloadFile::open(&root, &rel).unwrap();
        assert_eq!(first.etag(), again.etag());

        std::thread::sleep(std::time::Duration::from_millis(2));
        std::fs::write(dir.path().join("file.bin"), b"different").unwrap();
        let changed = DownloadFile::open(&root, &rel).unwrap();
        assert_ne!(first.etag(), changed.etag());
        assert_eq!(changed.size(), 9);
    }

    #[test]
    fn symlink_is_not_downloaded() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("target"), b"x").unwrap();
        std::os::unix::fs::symlink("target", dir.path().join("link")).unwrap();
        let root = Root::open_path(dir.path()).unwrap();
        assert!(DownloadFile::open(&root, &SafeRel::parse("link").unwrap()).is_err());
    }
}
