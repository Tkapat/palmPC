import { PermissionsAndroid, Platform } from 'react-native';

/** Android 17+ gates LAN/UDP/mDNS behind this runtime permission (SPEC §6.4). */
export const ACCESS_LOCAL_NETWORK = 'android.permission.ACCESS_LOCAL_NETWORK';

export function localNetworkPermissionRequired(): boolean {
  return Platform.OS === 'android' && Number(Platform.Version) >= 37;
}

const permission = ACCESS_LOCAL_NETWORK as unknown as Parameters<
  typeof PermissionsAndroid.request
>[0];

export async function ensureLocalNetworkPermission(): Promise<boolean> {
  if (!localNetworkPermissionRequired()) {
    return true;
  }
  const result = await PermissionsAndroid.request(permission);
  return result === PermissionsAndroid.RESULTS.GRANTED;
}

/** Checks the permission without showing a dialog (used to auto-reconnect on launch). */
export async function hasLocalNetworkPermission(): Promise<boolean> {
  if (!localNetworkPermissionRequired()) {
    return true;
  }
  return PermissionsAndroid.check(permission);
}

/**
 * Android 11+ gates broad storage behind the "All files access" appop, which has no runtime
 * dialog (the user toggles it in Settings). Android 10 and older use the legacy runtime grants.
 */
export function legacyStoragePermissionRequired(): boolean {
  return Platform.OS === 'android' && Number(Platform.Version) < 30;
}

export async function requestLegacyStoragePermission(): Promise<boolean> {
  if (!legacyStoragePermissionRequired()) {
    return true;
  }
  const result = await PermissionsAndroid.requestMultiple([
    PermissionsAndroid.PERMISSIONS.READ_EXTERNAL_STORAGE,
    PermissionsAndroid.PERMISSIONS.WRITE_EXTERNAL_STORAGE,
  ]);
  return Object.values(result).every(value => value === PermissionsAndroid.RESULTS.GRANTED);
}
