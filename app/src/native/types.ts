export type ConnectionState =
  | 'NO_AGENT'
  | 'DISCOVERING'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'DEGRADED'
  | 'NEEDS_REPAIR'
  | 'LOCAL_NETWORK_DENIED';

export type DiscoverySource = 'beacon' | 'mdns' | 'manual' | 'last-known' | 'mock';

export interface AgentInfo {
  agent_id: string;
  agent_name: string;
  proto: '1';
  server_time: string;
}

export interface RootInfo {
  id: string;
  name: string;
  writable: boolean;
  free_bytes: number;
  total_bytes: number;
}

export type HapticKind =
  | 'select'
  | 'tick'
  | 'lift'
  | 'hover'
  | 'drop'
  | 'success'
  | 'reject'
  | 'error';

export type HapticMode = 'off' | 'subtle' | 'strong';

export interface DeviceKeyInfo {
  fingerprint: string;
  deviceId: string;
}

export interface PairingPrepared {
  sas: string;
  sas_display: string;
  server_fp: string;
  host: string;
  port: number;
  agent_name: string;
}

export interface PairingResult {
  agent_id: string;
  agent_name: string;
  proto: '1';
  fp: string;
  host: string;
  port: number;
}

export interface ConnectionResult extends PairingResult {
  server_time: string;
}

export type TransferDirection = 'phone_to_laptop' | 'laptop_to_phone';

export type TransferBatchState =
  | 'running'
  | 'paused'
  | 'done'
  | 'done_with_errors'
  | 'failed'
  | 'cancelled';

export type TransferItemState =
  | 'queued'
  | 'preparing'
  | 'running'
  | 'verifying'
  | 'finalizing'
  | 'done'
  | 'failed'
  | 'paused'
  | 'cancelled'
  | 'needs_source'
  | 'needs_decision'
  | 'waiting_for_laptop'
  | 'done_source_kept';

export type TransferConflict = 'rename' | 'skip' | 'overwrite' | 'ask';

export type TransferSource = 'ui' | 'drop' | 'share';

export type TransferKind = 'copy' | 'move';

export interface TransferBatch {
  batchId: string;
  title: string;
  direction: TransferDirection;
  kind: TransferKind;
  state: TransferBatchState;
  conflict: TransferConflict;
  source: TransferSource;
  destRoot: string | null;
  destPath: string;
  sourceDeletable: boolean;
  filesDone: number;
  filesTotal: number;
  bytesDone: number;
  bytesTotal: number;
  failedCount: number;
  speedBps: number;
  etaSec: number;
  createdAt: number;
  finishedAt: number | null;
}

export interface TransferItem {
  id: string;
  batchId: string;
  name: string;
  state: TransferItemState;
  bytesDone: number;
  size: number;
  errorCode: string | null;
  isDir: boolean;
  srcRoot: string | null;
  srcPath: string;
  dstRoot: string | null;
  dstPath: string;
  mtimeMs: number;
  attempts: number;
}

export interface SpecItem {
  path?: string;
  uri?: string;
  root?: string;
  name?: string;
  isDir?: boolean;
  size?: number;
  mtime_ms?: number;
}

export interface BatchSpec {
  kind: TransferKind;
  direction: TransferDirection;
  items: SpecItem[];
  dest: { root?: string; path: string; createFolder?: string };
  conflict: TransferConflict;
  source: TransferSource;
  title?: string;
}

export interface TransferSnapshot {
  batches: TransferBatch[];
  items: TransferItem[];
}

export type PalmEvent =
  | {
      type: 'connection/state';
      state: ConnectionState;
      agent?: AgentInfo;
      source?: DiscoverySource;
      endpoint?: { host: string; port: number };
      pin?: string;
      error?: string;
    }
  | {
      type: 'discovery/found';
      agent: AgentInfo;
      host: string;
      port: number;
      source: DiscoverySource;
    }
  | { type: 'transfer/batch'; batch: TransferBatch }
  | { type: 'transfer/item'; item: TransferItem }
  | { type: 'transfer/items'; batchId: string; items: TransferItem[] }
  | { type: 'transfer/finished'; batch: TransferBatch }
  | { type: 'transfer/conflict'; batchId: string; itemId: string; name: string }
  | { type: 'transfer/attention'; batchId: string; itemId: string; reason: 'waiting_for_laptop' | 'android_timeout' }
  | { type: 'transfer/cleared' }
  | { type: 'storage/permission'; granted: boolean }
  | { type: 'share/received'; handleId: string; source: 'share'; items: IncomingItem[] }
  | {
      type: 'drop/dropped';
      handleId: string;
      source: 'drop';
      items: IncomingItem[];
      x?: number;
      y?: number;
    }
  | { type: 'drag/started'; internal: boolean; sessionId?: string }
  | { type: 'drag/position'; x: number; y: number }
  | { type: 'drag/dropped'; internal: boolean; sessionId?: string; x: number; y: number }
  | { type: 'drag/ended'; dropped: boolean; x?: number; y?: number; internal?: boolean };

export interface PhoneRoot {
  id: string;
  name: string;
  path: string;
  writable: boolean;
  free_bytes: number;
  total_bytes: number;
}

export interface PhoneEntry {
  name: string;
  path: string;
  kind: 'file' | 'dir';
  size: number;
  mtime_ms: number;
  hidden?: boolean;
}

export interface PhoneListing {
  path: string;
  entries: PhoneEntry[];
  next_offset: number | null;
}

export interface IncomingItem {
  handle: string;
  name: string;
  size: number;
  mime: string;
  uri: string;
}

export interface IncomingBatch {
  handleId: string;
  source: 'share' | 'drop';
  items: IncomingItem[];
  x?: number;
  y?: number;
}

export interface CopyLocalResult {
  copied: number;
  failed: number;
  kept: number;
}

export interface IncomingFinishResult {
  deleted: number;
  kept: number;
  failed: number;
}

export interface LocalCopySource {
  path?: string;
  uri?: string;
  name?: string;
  isDir?: boolean;
}

export interface SharedFile {
  uri: string;
  mime: string;
  name?: string;
}

export interface PickedFile {
  uri: string;
  name: string;
  size: number;
  mtimeMs: number;
}

export interface UploadRequest {
  host: string;
  port: number;
  pin: string;
  sourceUri: string;
  root: string;
  dir: string;
  name: string;
  size: number;
  mtimeMs?: number;
  conflict?: 'reject' | 'rename' | 'overwrite';
}

export interface NativeApi {
  ensureDeviceKey(): Promise<DeviceKeyInfo>;
  preparePairing(qrUri: string): Promise<PairingPrepared>;
  completePairing(deviceName: string): Promise<PairingResult>;
  startDiscovery(): Promise<{ paired: number }>;
  stopDiscovery(): Promise<void>;
  connectManual(host: string, port: number): Promise<ConnectionResult>;
  getInfo(host: string, port: number, pin: string): Promise<AgentInfo>;
  getRoots(host: string, port: number, pin: string): Promise<RootInfo[]>;
  request<T>(
    host: string,
    port: number,
    pin: string,
    method: string,
    path: string,
    body?: string,
  ): Promise<T>;
  sourcesPending(): Promise<IncomingBatch[]>;
  sourcesDiscard(handleId: string): Promise<void>;
  sourcesFinish(handleId: string, deleteOriginals: boolean): Promise<IncomingFinishResult>;
  startDrag(label: string, count: number, sessionId: string): Promise<void>;
  copyLocal(
    sources: LocalCopySource[],
    destDir: string,
    mode: 'copy' | 'move',
  ): Promise<CopyLocalResult>;
  pickFile(): Promise<PickedFile>;
  hasAllFilesAccess(): Promise<boolean>;
  openAllFilesSettings(): Promise<boolean>;
  getPhoneRoots(): Promise<PhoneRoot[]>;
  listPhoneDir(path: string, offset: number, limit: number): Promise<PhoneListing>;
  createPhoneDir(path: string): Promise<void>;
  ensurePhoneDir(path: string): Promise<void>;
  deletePhonePath(path: string): Promise<void>;
  searchPhone(
    rootPath: string,
    query: string,
    limit: number,
  ): Promise<{ entries: PhoneEntry[]; truncated: boolean }>;
  getPhoneFileUri(path: string): Promise<SharedFile>;
  downloadLaptopFile(
    host: string,
    port: number,
    pin: string,
    root: string,
    path: string,
    name: string,
  ): Promise<SharedFile>;
  downloadLaptopFileTo(
    host: string,
    port: number,
    pin: string,
    root: string,
    path: string,
    destPath: string,
  ): Promise<{ path: string; size: number }>;
  openFileUri(uri: string, mime: string): Promise<{ opened: boolean }>;
  shareFileUri(uri: string, mime: string, title: string): Promise<{ shared: boolean }>;
  setSecureScreen(enabled: boolean): Promise<void>;
  hapticsPlay(kind: HapticKind, mode: HapticMode): Promise<void>;
  uploadFile(request: UploadRequest): Promise<string>;
  getThumbnail(
    host: string,
    port: number,
    pin: string,
    root: string,
    path: string,
    size: number,
  ): Promise<string>;
  transfersEnqueue(spec: BatchSpec): Promise<string>;
  transfersPause(batchId: string): Promise<void>;
  transfersResume(batchId: string): Promise<void>;
  transfersCancel(batchId: string): Promise<void>;
  transfersRetryFailed(batchId: string): Promise<void>;
  transfersClearFinished(): Promise<void>;
  transfersResolveConflict(
    itemId: string,
    action: 'rename' | 'overwrite' | 'skip',
    applyToBatch: boolean,
  ): Promise<void>;
  transfersDeleteOriginals(batchId: string): Promise<number>;
  transfersSnapshot(): Promise<TransferSnapshot>;
  subscribe(listener: (event: PalmEvent) => void): () => void;
}

export class PalmNativeError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PalmNativeError';
  }
}
