export type EntryKind = 'file' | 'dir' | 'symlink' | 'other';
export type ConflictPolicy = 'reject' | 'rename' | 'overwrite';
export type JobOp = 'copy' | 'move' | 'delete';
export type JobState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
export type JobItemState = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

export interface Entry {
  name: string;
  path: string;
  kind: EntryKind;
  size: number;
  mtime_ms: number;
}

export interface ListOptions {
  path?: string;
  cursor?: string;
  limit?: number;
  sort?: 'name' | 'size' | 'mtime';
  order?: 'asc' | 'desc';
  dirsFirst?: boolean;
  showHidden?: boolean;
}

export interface ListResponse {
  entries: Entry[];
  next_cursor: string | null;
  skipped_count: number;
}

export interface HashResponse {
  sha256: string;
  size: number;
  mtime_ms: number;
}

export interface SearchResponse {
  entries: Entry[];
  truncated: boolean;
  skipped_count: number;
}

export interface UploadSession {
  upload_id: string;
  offset: number;
  chunk_size: number;
  size?: number;
  state?: 'active' | 'completed';
}

export interface UploadInput {
  root: string;
  dir: string;
  name: string;
  size: number;
  mtime_ms?: number;
  conflict?: ConflictPolicy;
}

export interface JobExpect {
  size: number;
  mtime_ms: number;
}

export interface JobItemInput {
  path: string;
  expect?: JobExpect;
}

export interface JobInput {
  op: JobOp;
  root: string;
  items: JobItemInput[];
  dest_root?: string;
  dest_dir?: string;
  conflict?: ConflictPolicy;
  permanent?: boolean;
}

export interface JobProgress {
  files_total: number;
  files_done: number;
  bytes_total: number;
  bytes_done: number;
}

export interface JobItem {
  path: string;
  state: JobItemState;
  error?: { code: string; message?: string };
}

export interface Job {
  job_id: string;
  op: JobOp;
  state: JobState;
  created_ms: number;
  started_ms: number | null;
  finished_ms: number | null;
  progress: JobProgress;
  items: JobItem[];
}

export interface TrashItem {
  trash_id: string;
  root: string;
  original_path: string;
  name: string;
  kind: EntryKind;
  size: number;
  mtime_ms: number;
  deleted_ms: number;
  deleted_by: string;
}

export interface TrashResponse {
  items: TrashItem[];
  next_cursor: string | null;
}

export interface DeviceInfo {
  device_id: string;
  name: string;
  paired_ms: number;
  last_seen_ms: number | null;
  current: boolean;
}

export interface DevicesResponse {
  devices: DeviceInfo[];
}

export interface Thumbnail {
  uri: string;
  etag?: string;
}
