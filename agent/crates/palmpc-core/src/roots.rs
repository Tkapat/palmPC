//! Configured roots shared by upload, job and API layers.

use std::collections::HashMap;
use std::sync::Arc;

use crate::confined::Root;

#[derive(Clone)]
pub struct RootHandle {
    pub root: Arc<Root>,
    pub name: String,
    pub writable: bool,
}

pub type RootMap = HashMap<String, RootHandle>;

impl RootHandle {
    pub fn new(root: Root, writable: bool) -> Self {
        Self {
            root: Arc::new(root),
            name: String::new(),
            writable,
        }
    }

    pub fn named(root: Root, name: impl Into<String>, writable: bool) -> Self {
        Self {
            root: Arc::new(root),
            name: name.into(),
            writable,
        }
    }
}
