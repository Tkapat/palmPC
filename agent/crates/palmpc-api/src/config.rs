//! Daemon configuration.

use std::collections::HashSet;
use std::fmt;
use std::path::{Path, PathBuf};

use serde::Deserialize;

use palmpc_core::confined::Root;
use palmpc_core::roots::{RootHandle, RootMap};

pub const DEFAULT_LISTEN: &str = "0.0.0.0:47820";

#[derive(Debug, Clone, Deserialize)]
pub struct Config {
    #[serde(default)]
    pub network: NetworkConfig,
    #[serde(default)]
    pub roots: Vec<RootConfig>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct NetworkConfig {
    #[serde(default = "default_listen")]
    pub listen: String,
    #[serde(default)]
    pub networks: Vec<String>,
}

impl Default for NetworkConfig {
    fn default() -> Self {
        Self {
            listen: default_listen(),
            networks: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct RootConfig {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    pub path: PathBuf,
    #[serde(default)]
    pub writable: bool,
}

#[derive(Debug)]
pub enum ConfigError {
    Io(std::io::Error),
    Parse(String),
    Invalid(String),
}

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ConfigError::Io(err) => write!(f, "{err}"),
            ConfigError::Parse(message) => write!(f, "config parse error: {message}"),
            ConfigError::Invalid(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for ConfigError {}

impl From<std::io::Error> for ConfigError {
    fn from(err: std::io::Error) -> Self {
        ConfigError::Io(err)
    }
}

impl Config {
    pub fn load(path: impl AsRef<Path>) -> Result<Self, ConfigError> {
        let text = std::fs::read_to_string(path)?;
        let config: Config =
            toml::from_str(&text).map_err(|err| ConfigError::Parse(err.to_string()))?;
        config.validate()?;
        Ok(config)
    }

    pub fn validate(&self) -> Result<(), ConfigError> {
        let mut ids = HashSet::new();
        for network in &self.network.networks {
            if network.parse::<ipnet::IpNet>().is_err() {
                return Err(ConfigError::Invalid(format!(
                    "invalid network CIDR: {network}"
                )));
            }
        }
        for root in &self.roots {
            if !valid_id(&root.id) {
                return Err(ConfigError::Invalid(format!(
                    "invalid root id: {}",
                    root.id
                )));
            }
            if !ids.insert(root.id.clone()) {
                return Err(ConfigError::Invalid(format!(
                    "duplicate root id: {}",
                    root.id
                )));
            }
            if root.path.as_os_str().is_empty() {
                return Err(ConfigError::Invalid(format!(
                    "root {} has no path",
                    root.id
                )));
            }
        }
        Ok(())
    }

    pub fn open_roots(&self) -> Result<RootMap, ConfigError> {
        let mut map = RootMap::new();
        for network in &self.network.networks {
            if network.parse::<ipnet::IpNet>().is_err() {
                return Err(ConfigError::Invalid(format!(
                    "invalid network CIDR: {network}"
                )));
            }
        }
        for root in &self.roots {
            let opened = Root::open_path(&root.path)
                .map_err(|err| ConfigError::Invalid(format!("root {}: {err}", root.id)))?;
            let name = root.name.clone().unwrap_or_else(|| root.id.clone());
            map.insert(
                root.id.clone(),
                RootHandle::named(opened, name, root.writable),
            );
        }
        Ok(map)
    }
}

fn valid_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.is_empty() || bytes.len() > 32 {
        return false;
    }
    let first = bytes[0];
    if !first.is_ascii_lowercase() && !first.is_ascii_digit() {
        return false;
    }
    bytes[1..].iter().all(|byte| {
        byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'_' || *byte == b'-'
    })
}

fn default_listen() -> String {
    DEFAULT_LISTEN.to_owned()
}
