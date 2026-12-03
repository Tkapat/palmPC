import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

/**
 * Native surface for the security-critical network layer.
 *
 * Every method is implemented in Kotlin. File bytes, private keys and sockets never cross this
 * bridge; only small JSON control messages do.
 */
export interface Spec extends TurboModule {
  /** Creates the Keystore key if needed and returns {fingerprint, deviceId} as JSON. */
  ensureDeviceKey(): Promise<string>;

  /**
   * Validates a `palmpc://pair?...` link and returns {sas, sas_display, server_fp, host, port,
   * agent_name} as JSON. The nonce, sec and proof stay in Kotlin.
   */
  preparePairing(qrUri: string): Promise<string>;

  /** Sends POST /v1/pair and resolves after the laptop approves; returns the paired agent JSON. */
  completePairing(deviceName: string): Promise<string>;

  /** Starts beacon + mDNS discovery for stored paired laptops; returns {"paired": n}. */
  startDiscovery(): Promise<string>;

  /** Stops discovery and clears the connection state. */
  stopDiscovery(): Promise<string>;

  /** Pinned probe of host:port against every stored paired laptop; returns the connected agent. */
  connectManual(host: string, port: number): Promise<string>;

  getInfo(host: string, port: number, pin: string): Promise<string>;

  getRoots(host: string, port: number, pin: string): Promise<string>;

  /** Generic pinned+mTLS request. `body` is '' for requests without a body. */
  request(
    host: string,
    port: number,
    pin: string,
    method: string,
    path: string,
    body: string,
  ): Promise<string>;

  /** Adds/clears FLAG_SECURE so QR/SAS/pairing screens cannot be captured. */
  setSecureScreen(enabled: boolean): Promise<string>;

  /**
   * Plays a haptic. `mode` is off|subtle|strong; `kind` is
   * select|tick|lift|hover|drop|success|reject|error.
   */
  hapticsPlay(kind: string, mode: string): Promise<void>;

  /** Returns cached share/drop batches: {"batches":[{handleId,source,items[]}]}. */
  sourcesPending(): Promise<string>;

  /** Deletes one cached incoming batch (files + metadata). */
  sourcesDiscard(handleId: string): Promise<void>;

  /**
   * Ends an incoming batch after it was copied. With `deleteOriginals` the source app's files
   * are deleted through the drag grant; resolves {deleted,kept,failed} as JSON.
   */
  sourcesFinish(handleId: string, deleteOriginals: boolean): Promise<string>;

  /** Starts a system drag for an in-app selection; resolves once the drag is live. */
  startDrag(label: string, count: number, sessionId: string): Promise<void>;

  /**
   * Copies phone paths or content URIs into a phone directory. `mode` is copy|move; a move
   * deletes the source only after its copy is written. Resolves {copied, failed, kept} as JSON.
   */
  copyLocal(sources: string, destDir: string, mode: string): Promise<string>;

  /** Opens the system document picker; resolves {uri,name,size,mtimeMs} as JSON. */
  pickFile(): Promise<string>;

  /** Reports whether the phone grants broad storage access; {"granted": bool}. */
  hasAllFilesAccess(): Promise<string>;

  /** Opens the OS "All files access" screen; {"opened": bool}. */
  openAllFilesSettings(): Promise<string>;

  /** Lists browsable phone storage roots; {"granted": bool, "roots": [...]}. */
  getPhoneRoots(): Promise<string>;

  /** Lists one page of a phone directory; {"path", "entries", "next_offset"}. */
  listPhoneDir(path: string, offset: number, limit: number): Promise<string>;

  /** Creates one phone directory (parents allowed). */
  createPhoneDir(path: string): Promise<string>;

  /** Idempotent phone mkdir: succeeds when the directory already exists. */
  ensurePhoneDir(path: string): Promise<string>;

  /** Permanently deletes one phone path (files or folders); JS must confirm first. */
  deletePhonePath(path: string): Promise<string>;

  /** Bounded recursive phone search; {"entries", "truncated"}. */
  searchPhone(rootPath: string, query: string, limit: number): Promise<string>;

  /** Returns a content:// URI + MIME for a phone file so another app can view/share it. */
  getPhoneFileUri(path: string): Promise<string>;

  /** Streams a laptop file into the app cache and returns {uri, mime, name}. */
  downloadLaptopFile(
    host: string,
    port: number,
    pin: string,
    root: string,
    path: string,
    name: string,
  ): Promise<string>;

  /**
   * Streams a laptop file straight into phone storage at `destPath` (parents created, name
   * de-duplicated). Returns {"path","size"}; bytes never cross the bridge.
   */
  downloadLaptopFileTo(
    host: string,
    port: number,
    pin: string,
    root: string,
    path: string,
    destPath: string,
  ): Promise<string>;

  /** Opens a content:// URI with the system viewer; {"opened": bool}. */
  openFileUri(uri: string, mime: string): Promise<string>;

  /** Opens the Android share sheet for a content:// URI; {"shared": bool}. */
  shareFileUri(uri: string, mime: string, title: string): Promise<string>;

  /** Uploads a local/content URI with HEAD resume and finish-SHA-256; returns the final Entry JSON. */
  uploadFile(
    host: string,
    port: number,
    pin: string,
    root: string,
    dir: string,
    name: string,
    sourceUri: string,
    size: number,
    mtimeMs: number,
    conflict: string,
  ): Promise<string>;

  /** Fetches an optional thumbnail into the app cache; rejects with `not_implemented` on 501. */
  getThumbnail(
    host: string,
    port: number,
    pin: string,
    root: string,
    path: string,
    size: number,
  ): Promise<string>;

  // ---------------------------------------------------------------- transfer engine

  /** Enqueues a BatchSpec (JSON) and resolves the new batch id. Starts the foreground service. */
  transfersEnqueue(spec: string): Promise<string>;

  transfersPause(batchId: string): Promise<void>;

  transfersResume(batchId: string): Promise<void>;

  transfersCancel(batchId: string): Promise<void>;

  transfersRetryFailed(batchId: string): Promise<void>;

  transfersClearFinished(): Promise<void>;

  /** `action` is rename|overwrite|skip; `applyToBatch` resolves every pending conflict at once. */
  transfersResolveConflict(
    itemId: string,
    action: string,
    applyToBatch: boolean,
  ): Promise<void>;

  /** Deletes verified phone-side sources of a copy batch; resolves how many were removed. */
  transfersDeleteOriginals(batchId: string): Promise<number>;

  /** Full queue mirror: {"batches":[...],"items":[...]}. */
  transfersSnapshot(): Promise<string>;
}

export default TurboModuleRegistry.get<Spec>('PalmNet');
