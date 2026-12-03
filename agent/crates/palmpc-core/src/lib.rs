//! Confined filesystem core for palmPC.
//!
//! This crate performs all filesystem work through directory file descriptors.
//! It contains no networking code.

pub mod confined;
pub mod download;
pub mod fsops;
pub mod jobs;
pub mod path;
pub mod roots;
pub mod upload;

pub use confined::{is_denied, RawDirEntry, Root};
pub use download::{
    parse_range, ByteRange, DownloadFile, DownloadPlan, DownloadStream, RangeError,
};
pub use fsops::{
    copy_file, copy_file_between, delete, empty_trash, hash_file, hash_file_checked, list,
    list_trash, mkdir, move_between, move_path, remove_tree, rename, restore, search,
    search_bounded, stat, trash, ConflictPolicy, DeleteResult, Entry, EntryKind, HashResult,
    ListOptions, ListPage, SearchPage, SortKey, SortOrder, TrashEntry,
};
pub use jobs::{
    CreateJob, Expect, ItemState, Job, JobError, JobItem, JobItemError, JobItemSpec, JobManager,
    JobOp, JobProgress, JobState,
};
pub use path::{PathError, SafeName, SafeRel};
pub use roots::{RootHandle, RootMap};
pub use upload::{
    CreateUpload, FinishOutcome, UploadError, UploadManager, UploadSession, UploadState,
    UploadStatus, DEFAULT_CHUNK_SIZE, MAX_ACTIVE_PER_DEVICE, MAX_CHUNK_SIZE, MIN_CHUNK_SIZE,
};
