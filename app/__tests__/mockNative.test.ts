import { createMockNative } from '../src/native/mock';
import { PalmNativeError } from '../src/native/types';

describe('mock native layer', () => {
  test('device key has a stable-looking fingerprint and 16-char id', async () => {
    const native = createMockNative();
    const key = await native.ensureDeviceKey();
    expect(key.deviceId).toHaveLength(16);
    expect(key.fingerprint.length).toBeGreaterThan(30);
  });

  test('info and roots parse like the real Kotlin JSON', async () => {
    const native = createMockNative();
    const info = await native.getInfo('127.0.0.1', 47820, 'pin');
    const roots = await native.getRoots('127.0.0.1', 47820, 'pin');
    expect(info.agent_name).toBe('Infinity-Laptop');
    expect(roots.map(root => root.id)).toContain('home');
  });

  test('missing pin fails with tls_error', async () => {
    const native = createMockNative();
    await expect(native.getInfo('127.0.0.1', 47820, '')).rejects.toMatchObject({
      code: 'tls_error',
    });
  });

  test('unknown route fails with not_found', async () => {
    const native = createMockNative();
    await expect(
      native.request('127.0.0.1', 47820, 'pin', 'GET', '/v1/nope'),
    ).rejects.toBeInstanceOf(PalmNativeError);
    await expect(
      native.request('127.0.0.1', 47820, 'pin', 'GET', '/v1/nope'),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  test('phone storage lists, creates and deletes entries', async () => {
    const native = createMockNative();
    await expect(native.hasAllFilesAccess()).resolves.toBe(true);
    const roots = await native.getPhoneRoots();
    expect(roots.map(root => root.id)).toContain('internal');
    const root = await native.listPhoneDir('/storage/emulated/0', 0, 100);
    expect(root.entries.map(entry => entry.name)).toContain('notes.txt');
    await native.createPhoneDir('/storage/emulated/0/NewFolder');
    const afterCreate = await native.listPhoneDir('/storage/emulated/0', 0, 100);
    expect(afterCreate.entries.map(entry => entry.name)).toContain('NewFolder');
    await native.deletePhonePath('/storage/emulated/0/NewFolder');
    const afterDelete = await native.listPhoneDir('/storage/emulated/0', 0, 100);
    expect(afterDelete.entries.map(entry => entry.name)).not.toContain('NewFolder');
  });

  test('next failure can be injected', async () => {
    const native = createMockNative();
    native.failNext('network down');
    await expect(native.getRoots('127.0.0.1', 47820, 'pin')).rejects.toMatchObject({
      code: 'mock_failure',
      message: 'network down',
    });
  });
});
