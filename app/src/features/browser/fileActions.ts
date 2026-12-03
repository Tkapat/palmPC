import type { PalmApi } from '../../api/client';
import type { Entry } from '../../api/types';
import type { NativeApi, SharedFile } from '../../native/types';

export function downloadLaptopFile(
  api: PalmApi,
  native: NativeApi,
  root: string,
  entry: Entry,
): Promise<SharedFile> {
  return native.downloadLaptopFile(
    api.endpoint.host,
    api.endpoint.port,
    api.endpoint.pin,
    root,
    entry.path,
    entry.name,
  );
}

export async function openLaptopFile(
  api: PalmApi,
  native: NativeApi,
  root: string,
  entry: Entry,
): Promise<boolean> {
  const shared = await downloadLaptopFile(api, native, root, entry);
  const result = await native.openFileUri(shared.uri, shared.mime);
  return result.opened;
}

export async function shareLaptopFile(
  api: PalmApi,
  native: NativeApi,
  root: string,
  entry: Entry,
): Promise<boolean> {
  const shared = await downloadLaptopFile(api, native, root, entry);
  const result = await native.shareFileUri(shared.uri, shared.mime, entry.name);
  return result.shared;
}

export async function openPhoneFile(
  native: NativeApi,
  entry: { path: string },
): Promise<boolean> {
  const shared = await native.getPhoneFileUri(entry.path);
  const result = await native.openFileUri(shared.uri, shared.mime);
  return result.opened;
}

export async function sharePhoneFile(
  native: NativeApi,
  entry: { path: string; name: string },
): Promise<boolean> {
  const shared = await native.getPhoneFileUri(entry.path);
  const result = await native.shareFileUri(shared.uri, shared.mime, entry.name);
  return result.shared;
}
