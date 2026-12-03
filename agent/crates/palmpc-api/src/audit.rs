//! Append-only JSONL audit log with size rotation.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::Value;

const MAX_BYTES: u64 = 10 * 1024 * 1024;
const KEEP: usize = 5;

pub struct AuditLog {
    path: PathBuf,
    lock: Mutex<()>,
}

impl AuditLog {
    pub fn new(path: impl AsRef<Path>) -> io::Result<Self> {
        let path = path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        Ok(Self {
            path,
            lock: Mutex::new(()),
        })
    }

    pub fn record(&self, event: Value) {
        let _guard = self.lock.lock().expect("audit lock");
        if let Err(err) = self.append(&event) {
            eprintln!("audit write failed: {err}");
        }
    }

    fn append(&self, event: &Value) -> io::Result<()> {
        let size = fs::metadata(&self.path).map(|meta| meta.len()).unwrap_or(0);
        if size >= MAX_BYTES {
            self.rotate()?;
        }
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .mode(0o600)
            .open(&self.path)?;
        serde_json::to_writer(&mut file, event)
            .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
        file.write_all(b"\n")?;
        Ok(())
    }

    fn rotate(&self) -> io::Result<()> {
        for index in (1..=KEEP).rev() {
            let from = if index == 1 {
                self.path.clone()
            } else {
                self.path.with_extension(format!("jsonl.{}", index - 1))
            };
            let to = self.path.with_extension(format!("jsonl.{index}"));
            if from.exists() {
                let _ = fs::rename(from, to);
            }
        }
        Ok(())
    }
}
