import { createApi } from '../src/api/client';
import { createMockNative } from '../src/native/mock';

function setup() {
  const native = createMockNative();
  const api = createApi(native, { host: '127.0.0.1', port: 47820, pin: 'pin' });
  return { native, api };
}

describe('v0.8 api client against the mock native layer', () => {
  test('lists a root and browses into a folder', async () => {
    const { api } = setup();
    const roots = await api.roots();
    expect(roots.map(root => root.id)).toContain('home');
    const home = await api.list('home');
    expect(home.entries.map(entry => entry.name)).toEqual(
      expect.arrayContaining(['Documents', 'notes.txt']),
    );
    const docs = await api.list('home', { path: 'Documents' });
    expect(docs.entries.map(entry => entry.name)).toContain('budget.csv');
  });

  test('mkdir, stat, rename and hash round-trip', async () => {
    const { api } = setup();
    const created = await api.mkdir('home', 'New Folder');
    expect(created.kind).toBe('dir');
    expect((await api.stat('home', 'New Folder')).kind).toBe('dir');

    const renamed = await api.rename('home', 'notes.txt', 'notes2.txt');
    expect(renamed.name).toBe('notes2.txt');
    await expect(api.stat('home', 'notes.txt')).rejects.toMatchObject({ code: 'not_found' });

    const hash = await api.hash('home', 'notes2.txt');
    expect(hash.sha256).toHaveLength(64);
  });

  test('search returns matching paths and respects limit', async () => {
    const { api } = setup();
    const result = await api.search('home', 'note', { limit: 10 });
    expect(result.entries.some(entry => entry.name === 'notes.txt')).toBe(true);
    expect(result.truncated).toBe(false);
  });

  test('resumable upload session can be created, read and finished', async () => {
    const { api } = setup();
    const session = await api.createUpload({ root: 'home', dir: '', name: 'new.bin', size: 10 });
    expect(session.upload_id).toBeTruthy();
    const status = await api.getUpload(session.upload_id);
    expect(status.upload_id).toBe(session.upload_id);
    const entry = await api.finishUpload(session.upload_id, '0'.repeat(64));
    expect(entry.name).toBe('new.bin');
    await expect(api.getUpload(session.upload_id)).rejects.toMatchObject({ code: 'not_found' });
  });

  test('pickFile returns a content URI with name, size and mtime', async () => {
    const { native } = setup();
    const picked = await native.pickFile();
    expect(picked.uri).toMatch(/^content:\/\//);
    expect(picked.name).toBe('photo.jpg');
    expect(picked.size).toBeGreaterThan(0);
    expect(picked.mtimeMs).toBeGreaterThan(0);
  });

  test('job can be fetched and cancelled', async () => {
    const { api } = setup();
    const created = await api.createJob({
      op: 'copy',
      root: 'home',
      items: [{ path: 'notes.txt' }],
      dest_root: 'home',
      dest_dir: 'Documents',
      conflict: 'rename',
    });
    const job = await api.getJob(created.job_id);
    expect(job.op).toBe('copy');
    expect(job.items).toHaveLength(1);
    const cancelled = await api.cancelJob(created.job_id);
    expect(cancelled.state).toBe('cancelled');
    expect((await api.getJob(created.job_id)).state).toBe('cancelled');
  });

  test('native uploadFile returns the created entry', async () => {
    const { api } = setup();
    const entry = await api.uploadFile('content://photo.jpg', {
      root: 'home',
      dir: 'Photos',
      name: 'photo.jpg',
      size: 2048,
      conflict: 'rename',
    });
    expect(entry.path).toBe('Photos/photo.jpg');
    expect((await api.list('home', { path: 'Photos' })).entries.map(item => item.name)).toContain(
      'photo.jpg',
    );
  });

  test('delete job moves an entry into trash, restore brings it back', async () => {
    const { api } = setup();
    const entry = await api.stat('home', 'notes.txt');
    const job = await api.createJob({
      op: 'delete',
      root: 'home',
      items: [{ path: 'notes.txt', expect: { size: entry.size, mtime_ms: entry.mtime_ms } }],
    });
    expect(job.job_id).toBeTruthy();
    await expect(api.stat('home', 'notes.txt')).rejects.toMatchObject({ code: 'not_found' });

    const trash = await api.listTrash('home');
    const item = trash.items.find(candidate => candidate.name === 'notes.txt');
    expect(item).toBeTruthy();
    if (!item) {
      return;
    }
    const restored = await api.restoreTrash('home', item.trash_id);
    expect(restored.path).toBe('notes.txt');
  });

  test('empty trash removes all items for the root', async () => {
    const { api } = setup();
    await api.emptyTrash('home');
    expect((await api.listTrash('home')).items).toHaveLength(0);
  });

  test('devices list includes the current phone and revoke removes it', async () => {
    const { api } = setup();
    const before = await api.listDevices();
    expect(before.devices.some(device => device.current)).toBe(true);
    await api.revokeSelf();
    const after = await api.listDevices();
    expect(after.devices.some(device => device.current)).toBe(false);
  });

  test('thumbnail 501 surfaces as null for icon fallback', async () => {
    const { api } = setup();
    await expect(api.thumbnail('media', 'photo.jpg')).resolves.toBeNull();
  });
});
