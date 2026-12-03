import { onNativeEvent } from './events';
import type { Spec } from './specs/NativePalmNet';
import type {
  CopyLocalResult,
  IncomingBatch,
  IncomingFinishResult,
  NativeApi,
  PalmEvent,
  PhoneListing,
  PhoneRoot,
  RootInfo,
  SharedFile,
  TransferSnapshot,
} from './types';
import { PalmNativeError } from './types';

function parse<T>(text: string): T {
  return JSON.parse(text) as T;
}

function wrap(error: unknown): never {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code ?? 'internal')
      : 'internal';
  const message = error instanceof Error ? error.message : String(error);
  throw new PalmNativeError(code, message);
}

async function call<T>(block: () => Promise<string>): Promise<T> {
  try {
    return parse<T>(await block());
  } catch (error) {
    return wrap(error);
  }
}

export function createNative(module: Spec): NativeApi {
  return {
    ensureDeviceKey() {
      return call(() => module.ensureDeviceKey());
    },

    preparePairing(qrUri) {
      return call(() => module.preparePairing(qrUri));
    },

    completePairing(deviceName) {
      return call(() => module.completePairing(deviceName));
    },

    startDiscovery() {
      return call(() => module.startDiscovery());
    },

    stopDiscovery() {
      return module
        .stopDiscovery()
        .then(() => undefined)
        .catch(wrap);
    },

    connectManual(host, port) {
      return call(() => module.connectManual(host, port));
    },

    getInfo(host, port, pin) {
      return call(() => module.getInfo(host, port, pin));
    },

    getRoots(host, port, pin) {
      return call<{ roots: RootInfo[] }>(() => module.getRoots(host, port, pin)).then(
        response => response.roots,
      );
    },

    request<T>(
      host: string,
      port: number,
      pin: string,
      method: string,
      path: string,
      body?: string,
    ) {
      return call<T>(() => module.request(host, port, pin, method, path, body ?? ''));
    },

    setSecureScreen(enabled) {
      return call(() => module.setSecureScreen(enabled));
    },

    hapticsPlay(kind, mode) {
      return module
        .hapticsPlay(kind, mode)
        .then(() => undefined)
        .catch(wrap);
    },

    async sourcesPending() {
      const result = await call<{ batches?: IncomingBatch[] }>(() =>
        module.sourcesPending(),
      );
      return result.batches ?? [];
    },

    sourcesDiscard(handleId) {
      return module
        .sourcesDiscard(handleId)
        .then(() => undefined)
        .catch(wrap);
    },

    sourcesFinish(handleId, deleteOriginals) {
      return call<IncomingFinishResult>(() =>
        module.sourcesFinish(handleId, deleteOriginals),
      );
    },

    startDrag(label, count, sessionId) {
      return module.startDrag(label, count, sessionId).catch(wrap);
    },

    copyLocal(sources, destDir, mode) {
      return call<CopyLocalResult>(() =>
        module.copyLocal(JSON.stringify(sources), destDir, mode),
      );
    },

    pickFile() {
      return call(() => module.pickFile());
    },

    async hasAllFilesAccess() {
      const result = await call<{ granted: boolean }>(() => module.hasAllFilesAccess());
      return result.granted === true;
    },

    async openAllFilesSettings() {
      const result = await call<{ opened: boolean }>(() => module.openAllFilesSettings());
      return result.opened === true;
    },

    async getPhoneRoots() {
      const result = await call<{ granted: boolean; roots?: PhoneRoot[] }>(() =>
        module.getPhoneRoots(),
      );
      return result.roots ?? [];
    },

    listPhoneDir(path, offset, limit) {
      return call<PhoneListing>(() => module.listPhoneDir(path, offset, limit));
    },

    createPhoneDir(path) {
      return module
        .createPhoneDir(path)
        .then(() => undefined)
        .catch(wrap);
    },

    ensurePhoneDir(path) {
      return module
        .ensurePhoneDir(path)
        .then(() => undefined)
        .catch(wrap);
    },

    deletePhonePath(path) {
      return module
        .deletePhonePath(path)
        .then(() => undefined)
        .catch(wrap);
    },

    searchPhone(rootPath, query, limit) {
      return call<{ entries: PhoneListing['entries']; truncated: boolean }>(() =>
        module.searchPhone(rootPath, query, limit),
      );
    },

    getPhoneFileUri(path) {
      return call<SharedFile>(() => module.getPhoneFileUri(path));
    },

    downloadLaptopFile(host, port, pin, root, path, name) {
      return call<SharedFile>(() =>
        module.downloadLaptopFile(host, port, pin, root, path, name),
      );
    },

    downloadLaptopFileTo(host, port, pin, root, path, destPath) {
      return call<{ path: string; size: number }>(() =>
        module.downloadLaptopFileTo(host, port, pin, root, path, destPath),
      );
    },

    openFileUri(uri, mime) {
      return call<{ opened: boolean }>(() => module.openFileUri(uri, mime));
    },

    shareFileUri(uri, mime, title) {
      return call<{ shared: boolean }>(() => module.shareFileUri(uri, mime, title));
    },

    uploadFile(request) {
      return module
        .uploadFile(
          request.host,
          request.port,
          request.pin,
          request.root,
          request.dir,
          request.name,
          request.sourceUri,
          request.size,
          request.mtimeMs ?? -1,
          request.conflict ?? 'reject',
        )
        .catch(wrap);
    },

    getThumbnail(host, port, pin, root, path, size) {
      return module.getThumbnail(host, port, pin, root, path, size).catch(wrap);
    },

    transfersEnqueue(spec) {
      return module.transfersEnqueue(JSON.stringify(spec)).catch(wrap);
    },

    transfersPause(batchId) {
      return module.transfersPause(batchId).catch(wrap);
    },

    transfersResume(batchId) {
      return module.transfersResume(batchId).catch(wrap);
    },

    transfersCancel(batchId) {
      return module.transfersCancel(batchId).catch(wrap);
    },

    transfersRetryFailed(batchId) {
      return module.transfersRetryFailed(batchId).catch(wrap);
    },

    transfersClearFinished() {
      return module.transfersClearFinished().catch(wrap);
    },

    transfersResolveConflict(itemId, action, applyToBatch) {
      return module.transfersResolveConflict(itemId, action, applyToBatch).catch(wrap);
    },

    transfersDeleteOriginals(batchId) {
      return module
        .transfersDeleteOriginals(batchId)
        .then(deleted => Number(deleted))
        .catch(wrap);
    },

    transfersSnapshot() {
      return call<TransferSnapshot>(() => module.transfersSnapshot());
    },

    subscribe(listener: (event: PalmEvent) => void): () => void {
      return onNativeEvent(listener);
    },
  };
}
