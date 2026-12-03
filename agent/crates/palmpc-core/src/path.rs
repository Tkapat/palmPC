//! Validated, root-relative paths for the confined filesystem.
//!
//! A [`SafeRel`] can only be constructed through [`SafeRel::parse`], which
//! enforces the path rules from the protocol spec:
//!
//! * relative only (no leading `/`)
//! * no empty components (`//`, leading/trailing `/`)
//! * no `.` or `..` components
//! * no NUL bytes
//! * total length <= 4096 bytes
//! * component length <= 255 bytes
//!
//! Backslashes are ordinary characters, not separators.

use std::fmt;
use std::path::{Path, PathBuf};

pub const MAX_PATH_BYTES: usize = 4096;
pub const MAX_COMPONENT_BYTES: usize = 255;

/// Errors returned when validating a wire path or name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PathError {
    Absolute,
    EmptyComponent,
    CurrentComponent,
    ParentComponent,
    NulByte,
    PathTooLong { len: usize },
    ComponentTooLong { len: usize },
    EmptyName,
    NameContainsSeparator,
}

impl fmt::Display for PathError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            PathError::Absolute => write!(f, "absolute paths are not allowed"),
            PathError::EmptyComponent => write!(f, "empty path components are not allowed"),
            PathError::CurrentComponent => write!(f, "`.` components are not allowed"),
            PathError::ParentComponent => write!(f, "`..` components are not allowed"),
            PathError::NulByte => write!(f, "NUL bytes are not allowed"),
            PathError::PathTooLong { len } => {
                write!(f, "path is {len} bytes (max {MAX_PATH_BYTES})")
            }
            PathError::ComponentTooLong { len } => {
                write!(f, "component is {len} bytes (max {MAX_COMPONENT_BYTES})")
            }
            PathError::EmptyName => write!(f, "name must not be empty"),
            PathError::NameContainsSeparator => write!(f, "name must not contain `/`"),
        }
    }
}

impl std::error::Error for PathError {}

/// A validated path relative to a shared root.
///
/// The empty string represents the root itself.
#[derive(Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct SafeRel {
    path: String,
}

impl SafeRel {
    /// The root-relative path (empty string means the root directory).
    pub fn root() -> Self {
        Self {
            path: String::new(),
        }
    }

    /// Parse and validate a wire path.
    pub fn parse(input: &str) -> Result<Self, PathError> {
        if input.is_empty() {
            return Ok(Self::root());
        }
        if input.starts_with('/') {
            return Err(PathError::Absolute);
        }
        if input.as_bytes().contains(&0) {
            return Err(PathError::NulByte);
        }
        if input.len() > MAX_PATH_BYTES {
            return Err(PathError::PathTooLong { len: input.len() });
        }
        for component in input.split('/') {
            if component.is_empty() {
                return Err(PathError::EmptyComponent);
            }
            if component == "." {
                return Err(PathError::CurrentComponent);
            }
            if component == ".." {
                return Err(PathError::ParentComponent);
            }
            if component.len() > MAX_COMPONENT_BYTES {
                return Err(PathError::ComponentTooLong {
                    len: component.len(),
                });
            }
        }
        Ok(Self {
            path: input.to_owned(),
        })
    }

    /// Build a path from already validated components.
    ///
    /// Components are validated with the same rules as [`SafeRel::parse`].
    pub fn from_components<I, S>(components: I) -> Result<Self, PathError>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let mut out = String::new();
        for component in components {
            let component = component.as_ref();
            if component.is_empty() {
                return Err(PathError::EmptyComponent);
            }
            if component == "." {
                return Err(PathError::CurrentComponent);
            }
            if component == ".." {
                return Err(PathError::ParentComponent);
            }
            if component.as_bytes().contains(&0) {
                return Err(PathError::NulByte);
            }
            if component.len() > MAX_COMPONENT_BYTES {
                return Err(PathError::ComponentTooLong {
                    len: component.len(),
                });
            }
            if !out.is_empty() {
                out.push('/');
            }
            out.push_str(component);
        }
        if out.len() > MAX_PATH_BYTES {
            return Err(PathError::PathTooLong { len: out.len() });
        }
        Ok(Self { path: out })
    }

    pub fn is_root(&self) -> bool {
        self.path.is_empty()
    }

    pub fn as_str(&self) -> &str {
        &self.path
    }

    pub fn as_path(&self) -> &Path {
        Path::new(&self.path)
    }

    pub fn to_path_buf(&self) -> PathBuf {
        PathBuf::from(&self.path)
    }

    /// Path components, excluding the root.
    pub fn components(&self) -> impl Iterator<Item = &str> {
        self.path
            .split('/')
            .filter(|component| !component.is_empty())
    }

    /// Parent path, or `None` for the root.
    pub fn parent(&self) -> Option<SafeRel> {
        if self.is_root() {
            return None;
        }
        match self.path.rfind('/') {
            Some(index) => Some(Self {
                path: self.path[..index].to_owned(),
            }),
            None => Some(Self::root()),
        }
    }

    /// Final component, or `None` for the root.
    pub fn file_name(&self) -> Option<&str> {
        if self.is_root() {
            return None;
        }
        match self.path.rfind('/') {
            Some(index) => Some(&self.path[index + 1..]),
            None => Some(&self.path),
        }
    }

    /// Append a validated single-component name.
    pub fn join_name(&self, name: &SafeName) -> Result<SafeRel, PathError> {
        let mut components: Vec<&str> = self.components().collect();
        components.push(name.as_str());
        SafeRel::from_components(components)
    }
}

impl fmt::Display for SafeRel {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.is_root() {
            f.write_str(".")
        } else {
            f.write_str(&self.path)
        }
    }
}

impl fmt::Debug for SafeRel {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_tuple("SafeRel").field(&self.path).finish()
    }
}

/// A single validated path component (a file or directory name).
#[derive(Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct SafeName {
    name: String,
}

impl SafeName {
    pub fn parse(input: &str) -> Result<Self, PathError> {
        if input.is_empty() {
            return Err(PathError::EmptyName);
        }
        if input.as_bytes().contains(&0) {
            return Err(PathError::NulByte);
        }
        if input.contains('/') {
            return Err(PathError::NameContainsSeparator);
        }
        if input == "." {
            return Err(PathError::CurrentComponent);
        }
        if input == ".." {
            return Err(PathError::ParentComponent);
        }
        if input.len() > MAX_COMPONENT_BYTES {
            return Err(PathError::ComponentTooLong { len: input.len() });
        }
        Ok(Self {
            name: input.to_owned(),
        })
    }

    pub fn as_str(&self) -> &str {
        &self.name
    }

    pub fn as_path(&self) -> &Path {
        Path::new(&self.name)
    }
}

impl fmt::Display for SafeName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.name)
    }
}

impl fmt::Debug for SafeName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_tuple("SafeName").field(&self.name).finish()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rejected(input: &str) -> PathError {
        SafeRel::parse(input).expect_err("path should be rejected")
    }

    #[test]
    fn traversal_corpus_is_rejected() {
        let cases = [
            "/etc/passwd",
            "/",
            "../x",
            "..",
            ".",
            "a/../b",
            "a/../../b",
            "a/..",
            "a/./b",
            "./a",
            "a//b",
            "a/",
            "/a",
            "a\0b",
            "\0",
            "a/b/..",
            "a/b/.",
            "a//",
        ];
        for input in cases {
            assert!(
                SafeRel::parse(input).is_err(),
                "expected rejection for {input:?}"
            );
        }
        assert_eq!(rejected("/x"), PathError::Absolute);
        assert_eq!(rejected(".."), PathError::ParentComponent);
        assert_eq!(rejected("."), PathError::CurrentComponent);
        assert_eq!(rejected("a//b"), PathError::EmptyComponent);
        assert_eq!(rejected("a\0b"), PathError::NulByte);
    }

    #[test]
    fn normal_paths_are_accepted() {
        for input in [
            "",
            "a",
            "a/b",
            "a/b/c",
            ".hidden",
            "..foo",
            "a/..bar",
            "a b/c d",
            "back\\slash",
            "üñï/çøde",
            "a.b.c",
            "-",
        ] {
            let parsed = SafeRel::parse(input).unwrap_or_else(|e| panic!("{input:?}: {e}"));
            assert_eq!(parsed.as_str(), input);
        }
        assert!(SafeRel::parse("").unwrap().is_root());
    }

    #[test]
    fn length_limits() {
        let long_component = "a".repeat(MAX_COMPONENT_BYTES + 1);
        assert!(matches!(
            SafeRel::parse(&long_component),
            Err(PathError::ComponentTooLong { .. })
        ));

        let mut long_path = String::new();
        while long_path.len() <= MAX_PATH_BYTES {
            long_path.push_str(&"a".repeat(200));
            long_path.push('/');
        }
        assert!(matches!(
            SafeRel::parse(&long_path),
            Err(PathError::PathTooLong { .. })
        ));
    }

    #[test]
    fn parent_and_name() {
        let rel = SafeRel::parse("a/b/c").unwrap();
        assert_eq!(rel.parent().unwrap().as_str(), "a/b");
        assert_eq!(rel.file_name(), Some("c"));
        let rel = SafeRel::parse("a").unwrap();
        assert!(rel.parent().unwrap().is_root());
        assert_eq!(rel.file_name(), Some("a"));
        assert!(SafeRel::root().parent().is_none());
        assert!(SafeRel::root().file_name().is_none());
    }

    #[test]
    fn safe_name_rules() {
        assert!(SafeName::parse("file.txt").is_ok());
        assert!(SafeName::parse("").is_err());
        assert!(SafeName::parse("a/b").is_err());
        assert!(SafeName::parse(".").is_err());
        assert!(SafeName::parse("..").is_err());
        assert!(SafeName::parse("a\0b").is_err());
    }

    use proptest::prelude::*;

    fn safe_component() -> impl Strategy<Value = String> {
        "[a-zA-Z0-9._ \\\\-]{1,20}".prop_map(|s| {
            if s == "." || s == ".." {
                format!("x{s}")
            } else {
                s
            }
        })
    }

    proptest! {
        #[test]
        fn parsed_paths_obey_invariants(input in ".{0,500}") {
            if let Ok(rel) = SafeRel::parse(&input) {
                let s = rel.as_str();
                prop_assert!(!s.starts_with('/'));
                prop_assert!(!s.as_bytes().contains(&0));
                prop_assert!(s.len() <= MAX_PATH_BYTES);
                prop_assert!(!s.contains("//"));
                prop_assert!(!s.ends_with('/'));
                if !s.is_empty() {
                    for component in s.split('/') {
                        prop_assert!(!component.is_empty());
                        prop_assert_ne!(component, ".");
                        prop_assert_ne!(component, "..");
                        prop_assert!(component.len() <= MAX_COMPONENT_BYTES);
                    }
                }
                let reparsed = SafeRel::parse(s).expect("accepted path must reparse");
                prop_assert_eq!(reparsed, rel);
            }
        }

        #[test]
        fn generated_safe_paths_roundtrip(components in prop::collection::vec(safe_component(), 0..8)) {
            let rel = SafeRel::from_components(&components).expect("generated components are valid");
            prop_assert_eq!(SafeRel::parse(rel.as_str()).unwrap(), rel.clone());
            let roundtrip: Vec<&str> = rel.components().collect();
            let expected: Vec<&str> = components.iter().map(String::as_str).collect();
            prop_assert_eq!(roundtrip, expected);
        }
    }
}
