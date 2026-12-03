import { createNative } from '../src/native/real';
import type { Spec } from '../src/native/specs/NativePalmNet';
import { PalmNativeError } from '../src/native/types';

function fakeSpec(overrides: Partial<Spec> = {}): Spec {
  return {
    ensureDeviceKey: async () => '{"fingerprint":"fp","deviceId":"0123456789abcdef"}',
    preparePairing: async () =>
      '{"sas":"482913","sas_display":"482 913","server_fp":"fp","host":"10.0.0.2","port":47822,"agent_name":"laptop"}',
    completePairing: async () =>
      '{"agent_id":"0123456789abcdef","agent_name":"laptop","proto":"1","fp":"fp","host":"10.0.0.2","port":47822}',
    startDiscovery: async () => '{"paired":1}',
    stopDiscovery: async () => '{}',
    connectManual: async () =>
      '{"agent_id":"0123456789abcdef","agent_name":"laptop","proto":"1","server_time":"2026-11-30T20:38:04Z","fp":"fp","host":"10.0.0.2","port":47820}',
    getInfo: async () =>
      '{"agent_id":"0123456789abcdef","agent_name":"laptop","proto":"1","server_time":"2026-11-30T20:38:04.475Z"}',
    getRoots: async () =>
      '{"roots":[{"id":"home","name":"Home","writable":true,"free_bytes":1,"total_bytes":2}]}',
    request: async () => '{"ok":true}',
    setSecureScreen: async () => '{}',
    pickFile: async () =>
      '{"uri":"content://x/y","name":"y","size":1,"mtimeMs":1}',
    uploadFile: async () =>
      '{"name":"y","path":"y","kind":"file","size":1,"mtime_ms":1}',
    getThumbnail: async () => '{"uri":"file:///tmp/y.jpg"}',
    hasAllFilesAccess: async () => '{"granted":true}',
    openAllFilesSettings: async () => '{"opened":true}',
    getPhoneRoots: async () =>
      '{"granted":true,"roots":[{"id":"internal","name":"Internal storage","path":"/storage/emulated/0","writable":true}]}',
    listPhoneDir: async () =>
      '{"path":"/storage/emulated/0","entries":[{"name":"notes.txt","path":"/storage/emulated/0/notes.txt","kind":"file","size":12,"mtime_ms":1}],"next_offset":null}',
    createPhoneDir: async () => '{}',
    ensurePhoneDir: async () => '{}',
    deletePhonePath: async () => '{}',
    searchPhone: async () =>
      '{"entries":[{"name":"notes.txt","path":"/storage/emulated/0/notes.txt","kind":"file","size":12,"mtime_ms":1}],"truncated":false}',
    getPhoneFileUri: async () =>
      '{"uri":"content://app.palmpc.fileprovider/external/x","mime":"text/plain","name":"notes.txt"}',
    downloadLaptopFile: async () =>
      '{"uri":"content://app.palmpc.fileprovider/cache/x","mime":"text/plain","name":"notes.txt"}',
    downloadLaptopFileTo: async () => '{"path":"/storage/emulated/0/x","size":1}',
    openFileUri: async () => '{"opened":true}',
    shareFileUri: async () => '{"shared":true}',
    ...overrides,
  } as Spec;
}

describe('real native wrapper JSON shapes', () => {
  test('getRoots unwraps the RootsResponse envelope', async () => {
    const native = createNative(fakeSpec());
    const roots = await native.getRoots('h', 1, 'pin');
    expect(roots).toEqual([
      { id: 'home', name: 'Home', writable: true, free_bytes: 1, total_bytes: 2 },
    ]);
  });

  test('request returns the parsed body for the API client', async () => {
    const native = createNative(fakeSpec());
    await expect(native.request('h', 1, 'pin', 'GET', '/v1/info')).resolves.toEqual({
      ok: true,
    });
  });

  test('pickFile returns parsed metadata and preserves native error codes', async () => {
    const native = createNative(fakeSpec());
    await expect(native.pickFile()).resolves.toEqual({
      uri: 'content://x/y',
      name: 'y',
      size: 1,
      mtimeMs: 1,
    });
    const failing = createNative(
      fakeSpec({
        pickFile: async () => {
          throw new PalmNativeError('cancelled', 'cancelled');
        },
      }),
    );
    await expect(failing.pickFile()).rejects.toMatchObject({ code: 'cancelled' });
  });

  test('preparePairing and completePairing parse their JSON results', async () => {
    const native = createNative(fakeSpec());
    await expect(native.preparePairing('palmpc://pair?v=1')).resolves.toMatchObject({
      sas: '482913',
      sas_display: '482 913',
      host: '10.0.0.2',
      port: 47822,
    });
    await expect(native.completePairing('Pixel')).resolves.toMatchObject({
      agent_id: '0123456789abcdef',
      proto: '1',
      fp: 'fp',
      host: '10.0.0.2',
    });
  });

  test('phone storage wrappers parse their JSON shapes', async () => {
    const native = createNative(fakeSpec());
    await expect(native.hasAllFilesAccess()).resolves.toBe(true);
    await expect(native.openAllFilesSettings()).resolves.toBe(true);
    await expect(native.getPhoneRoots()).resolves.toEqual([
      {
        id: 'internal',
        name: 'Internal storage',
        path: '/storage/emulated/0',
        writable: true,
      },
    ]);
    await expect(
      native.listPhoneDir('/storage/emulated/0', 0, 100),
    ).resolves.toMatchObject({
      path: '/storage/emulated/0',
      entries: [{ name: 'notes.txt', kind: 'file', size: 12 }],
      next_offset: null,
    });
    await expect(native.createPhoneDir('/storage/emulated/0/x')).resolves.toBeUndefined();
    await expect(native.deletePhonePath('/storage/emulated/0/x')).resolves.toBeUndefined();
    await expect(native.getPhoneFileUri('/storage/emulated/0/notes.txt')).resolves.toMatchObject({
      uri: 'content://app.palmpc.fileprovider/external/x',
      mime: 'text/plain',
    });
    await expect(
      native.downloadLaptopFile('h', 1, 'pin', 'home', 'notes.txt', 'notes.txt'),
    ).resolves.toMatchObject({ name: 'notes.txt' });
    await expect(native.openFileUri('content://x', 'text/plain')).resolves.toEqual({
      opened: true,
    });
    await expect(native.shareFileUri('content://x', 'text/plain', 'Share')).resolves.toEqual({
      shared: true,
    });
  });

  test('discovery and manual connect parse their JSON results', async () => {
    const native = createNative(fakeSpec());
    await expect(native.startDiscovery()).resolves.toEqual({ paired: 1 });
    await expect(native.stopDiscovery()).resolves.toBeUndefined();
    await expect(native.connectManual('10.0.0.2', 47820)).resolves.toMatchObject({
      agent_id: '0123456789abcdef',
      server_time: '2026-11-30T20:38:04Z',
      host: '10.0.0.2',
      port: 47820,
    });
  });
});
