//! Persistent trusted-device registry.

use std::fmt;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, RwLock};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

use crate::tls::{DeviceId, Fingerprint, TrustedDevices};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceRecord {
    pub device_id: String,
    pub name: String,
    pub fp: String,
    pub paired_ms: i64,
    #[serde(default)]
    pub last_seen_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceView {
    pub device_id: String,
    pub name: String,
    pub paired_ms: i64,
    pub last_seen_ms: Option<i64>,
    pub current: bool,
}

#[derive(Debug)]
pub enum RegistryError {
    Io(io::Error),
    Invalid(String),
}

impl fmt::Display for RegistryError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RegistryError::Io(err) => write!(f, "{err}"),
            RegistryError::Invalid(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for RegistryError {}

impl From<io::Error> for RegistryError {
    fn from(err: io::Error) -> Self {
        RegistryError::Io(err)
    }
}

pub struct DeviceRegistry {
    path: PathBuf,
    devices: RwLock<Vec<DeviceRecord>>,
    last_loaded: Mutex<Option<SystemTime>>,
}

impl fmt::Debug for DeviceRegistry {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let count = self
            .devices
            .read()
            .map(|devices| devices.len())
            .unwrap_or(0);
        f.debug_struct("DeviceRegistry")
            .field("path", &self.path)
            .field("count", &count)
            .finish()
    }
}

impl DeviceRegistry {
    pub fn load(path: impl AsRef<Path>) -> Result<Self, RegistryError> {
        let path = path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
            fs::set_permissions(parent, fs::Permissions::from_mode(0o700))?;
        }
        let devices = match fs::read_to_string(&path) {
            Ok(text) if text.trim().is_empty() => Vec::new(),
            Ok(text) => serde_json::from_str(&text)
                .map_err(|err| RegistryError::Invalid(format!("bad devices.json: {err}")))?,
            Err(err) if err.kind() == io::ErrorKind::NotFound => Vec::new(),
            Err(err) => return Err(err.into()),
        };
        let modified = fs::metadata(&path).and_then(|meta| meta.modified()).ok();
        Ok(Self {
            path,
            devices: RwLock::new(devices),
            last_loaded: Mutex::new(modified),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn add(
        &self,
        fingerprint: &Fingerprint,
        name: &str,
        paired_ms: i64,
    ) -> Result<DeviceRecord, RegistryError> {
        if name.is_empty() || name.len() > 64 {
            return Err(RegistryError::Invalid("invalid device name".into()));
        }
        let fp = fingerprint.to_base64url();
        let record = DeviceRecord {
            device_id: fingerprint.device_id().as_str().to_owned(),
            name: name.to_owned(),
            fp,
            paired_ms,
            last_seen_ms: None,
        };
        let mut devices = self.devices.write().expect("registry lock");
        if let Some(existing) = devices.iter_mut().find(|device| device.fp == record.fp) {
            existing.name = record.name.clone();
            existing.paired_ms = record.paired_ms;
            existing.last_seen_ms = None;
        } else {
            devices.push(record.clone());
        }
        self.save_locked(&devices)?;
        Ok(record)
    }

    pub fn list(&self, current: &Fingerprint) -> Vec<DeviceView> {
        self.reload_if_changed();
        let current_fp = current.to_base64url();
        let devices = self.devices.read().expect("registry lock");
        let mut out: Vec<DeviceView> = devices
            .iter()
            .map(|device| DeviceView {
                device_id: device.device_id.clone(),
                name: device.name.clone(),
                paired_ms: device.paired_ms,
                last_seen_ms: device.last_seen_ms,
                current: device.fp == current_fp,
            })
            .collect();
        out.sort_by(|a, b| {
            a.paired_ms
                .cmp(&b.paired_ms)
                .then_with(|| a.device_id.cmp(&b.device_id))
        });
        out
    }

    pub fn revoke_self(&self, fingerprint: &Fingerprint) -> Result<bool, RegistryError> {
        self.reload_if_changed();
        let fp = fingerprint.to_base64url();
        let mut devices = self.devices.write().expect("registry lock");
        let before = devices.len();
        devices.retain(|device| device.fp != fp);
        if devices.len() == before {
            return Ok(false);
        }
        self.save_locked(&devices)?;
        Ok(true)
    }

    pub fn touch(&self, fingerprint: &Fingerprint, now_ms: i64) -> Result<(), RegistryError> {
        let fp = fingerprint.to_base64url();
        let mut devices = self.devices.write().expect("registry lock");
        if let Some(device) = devices.iter_mut().find(|device| device.fp == fp) {
            let stale = device
                .last_seen_ms
                .map(|last| now_ms.saturating_sub(last) >= 60_000)
                .unwrap_or(true);
            device.last_seen_ms = Some(now_ms);
            if stale {
                self.save_locked(&devices)?;
            }
        }
        Ok(())
    }

    pub fn device_id(&self, fingerprint: &Fingerprint) -> Option<DeviceId> {
        Some(fingerprint.device_id())
    }

    fn reload_if_changed(&self) {
        let modified = fs::metadata(&self.path)
            .and_then(|meta| meta.modified())
            .ok();
        {
            let last = self.last_loaded.lock().expect("registry mtime lock");
            if *last == modified {
                return;
            }
        }
        let devices = match fs::read_to_string(&self.path) {
            Ok(text) if text.trim().is_empty() => Vec::new(),
            Ok(text) => match serde_json::from_str(&text) {
                Ok(devices) => devices,
                Err(_) => return,
            },
            Err(_) => Vec::new(),
        };
        *self.devices.write().expect("registry lock") = devices;
        *self.last_loaded.lock().expect("registry mtime lock") = modified;
    }

    fn save_locked(&self, devices: &[DeviceRecord]) -> io::Result<()> {
        let json = serde_json::to_vec_pretty(devices)
            .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
        let tmp = self.path.with_extension("json.tmp");
        let mut options = OpenOptions::new();
        options.write(true).create(true).truncate(true).mode(0o600);
        let mut file = options.open(&tmp)?;
        file.write_all(&json)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, &self.path)?;
        Ok(())
    }
}

impl TrustedDevices for DeviceRegistry {
    fn is_trusted(&self, fingerprint: &Fingerprint) -> bool {
        self.reload_if_changed();
        let fp = fingerprint.to_base64url();
        self.devices
            .read()
            .expect("registry lock")
            .iter()
            .any(|device| device.fp == fp)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fingerprint(byte: u8) -> Fingerprint {
        Fingerprint::from_bytes([byte; 32])
    }

    #[test]
    fn add_list_persist_and_revoke() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("devices.json");
        let registry = DeviceRegistry::load(&path).unwrap();
        let current = fingerprint(1);
        let other = fingerprint(2);
        registry.add(&current, "Pixel", 100).unwrap();
        registry.add(&other, "Tablet", 200).unwrap();
        registry.touch(&current, 300).unwrap();

        let list = registry.list(&current);
        assert_eq!(list.len(), 2);
        assert!(list[0].current);
        assert_eq!(list[0].last_seen_ms, Some(300));
        assert!(!list[1].current);
        assert!(registry.is_trusted(&current));
        assert!(registry.is_trusted(&other));

        drop(registry);
        let registry = DeviceRegistry::load(&path).unwrap();
        assert!(registry.is_trusted(&current));
        assert_eq!(registry.list(&current).len(), 2);
        assert!(registry.revoke_self(&current).unwrap());
        assert!(!registry.is_trusted(&current));
        assert!(registry.is_trusted(&other));
        assert!(!registry.revoke_self(&current).unwrap());
    }

    #[test]
    fn rejects_bad_names() {
        let dir = tempfile::tempdir().unwrap();
        let registry = DeviceRegistry::load(dir.path().join("devices.json")).unwrap();
        assert!(matches!(
            registry.add(&fingerprint(1), "", 1),
            Err(RegistryError::Invalid(_))
        ));
        assert!(matches!(
            registry.add(&fingerprint(1), &"x".repeat(65), 1),
            Err(RegistryError::Invalid(_))
        ));
    }
}
