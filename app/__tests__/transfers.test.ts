import { useTransfers } from '../src/state/transfers';
import type { TransferBatch, TransferItem } from '../src/native/types';
import { downloadSpec, incomingSpec, uploadSpec } from '../src/features/browser/crossTransfer';

const batch = (id: string, state: TransferBatch['state'] = 'running'): TransferBatch => ({
  batchId: id,
  title: id,
  direction: 'phone_to_laptop',
  kind: 'copy',
  state,
  conflict: 'rename',
  source: 'ui',
  destRoot: 'home',
  destPath: '',
  sourceDeletable: false,
  filesDone: 0,
  filesTotal: 1,
  bytesDone: 0,
  bytesTotal: 100,
  failedCount: 0,
  speedBps: 0,
  etaSec: -1,
  createdAt: 1,
  finishedAt: null,
});

const item = (id: string, batchId: string): TransferItem => ({
  id,
  batchId,
  name: id,
  state: 'queued',
  bytesDone: 0,
  size: 100,
  errorCode: null,
  isDir: false,
  srcRoot: null,
  srcPath: `/src/${id}`,
  dstRoot: 'home',
  dstPath: id,
  mtimeMs: 0,
  attempts: 0,
});

describe('transfers store', () => {
  beforeEach(() => {
    useTransfers.setState({ batches: [], items: [], conflicts: [], hydrated: false });
  });

  test('hydrate seeds the mirror and sorts newest first', () => {
    useTransfers.getState().hydrate({
      batches: [{ ...batch('old'), createdAt: 1 }, { ...batch('new'), createdAt: 5 }],
      items: [item('a', 'old'), item('b', 'new')],
    });
    expect(useTransfers.getState().batches.map(b => b.batchId)).toEqual(['new', 'old']);
    expect(useTransfers.getState().items).toHaveLength(2);
    expect(useTransfers.getState().hydrated).toBe(true);
  });

  test('upsertBatch replaces in place and upsertItem appends', () => {
    useTransfers.getState().upsertBatch(batch('x'));
    useTransfers.getState().upsertBatch({ ...batch('x'), state: 'paused' });
    expect(useTransfers.getState().batches).toEqual([expect.objectContaining({ state: 'paused' })]);
    useTransfers.getState().upsertItem(item('a', 'x'));
    useTransfers.getState().upsertItem({ ...item('a', 'x'), bytesDone: 50 });
    expect(useTransfers.getState().items).toHaveLength(1);
    expect(useTransfers.getState().items[0].bytesDone).toBe(50);
  });

  test('cleared drops terminal batches only', () => {
    useTransfers.getState().hydrate({
      batches: [batch('done', 'done'), batch('live', 'running')],
      items: [item('a', 'done'), item('b', 'live')],
    });
    useTransfers.getState().cleared();
    expect(useTransfers.getState().batches.map(b => b.batchId)).toEqual(['live']);
    expect(useTransfers.getState().items.map(i => i.id)).toEqual(['b']);
  });

  test('conflicts are deduped and dismissed by item or batch', () => {
    useTransfers.getState().addConflict({ itemId: 'a', batchId: 'x', name: 'a' });
    useTransfers.getState().addConflict({ itemId: 'a', batchId: 'x', name: 'a' });
    useTransfers.getState().addConflict({ itemId: 'b', batchId: 'x', name: 'b' });
    expect(useTransfers.getState().conflicts).toHaveLength(2);
    useTransfers.getState().dismissConflicts('a');
    expect(useTransfers.getState().conflicts.map(c => c.itemId)).toEqual(['b']);
    useTransfers.getState().dismissConflicts('x');
    expect(useTransfers.getState().conflicts).toHaveLength(0);
  });
});

describe('transfer specs', () => {
  test('upload spec carries phone paths and folder markers', () => {
    const spec = uploadSpec(
      [
        { name: 'a.txt', path: '/sdcard/a.txt', kind: 'file', size: 12, mtime_ms: 42 },
        { name: 'Dir', path: '/sdcard/Dir', kind: 'dir', size: 0, mtime_ms: -1 },
      ],
      'home',
      'Docs',
      'move',
      'ask',
    );
    expect(spec.direction).toBe('phone_to_laptop');
    expect(spec.kind).toBe('move');
    expect(spec.items[1]).toEqual(
      expect.objectContaining({ path: '/sdcard/Dir', isDir: true, mtime_ms: undefined }),
    );
    expect(spec.dest).toEqual({ root: 'home', path: 'Docs' });
  });

  test('download spec keeps the laptop root per item', () => {
    const spec = downloadSpec(
      'home',
      [{ name: 'a.txt', path: 'Docs/a.txt', kind: 'file', size: 12, mtime_ms: 5 }],
      '/sdcard/Download',
      'copy',
      'rename',
    );
    expect(spec.direction).toBe('laptop_to_phone');
    expect(spec.items[0].root).toBe('home');
    expect(spec.items[0].path).toBe('Docs/a.txt');
    expect(spec.dest).toEqual({ path: '/sdcard/Download' });
  });

  test('incoming spec uses cache uris and share source', () => {
    const spec = incomingSpec(
      [{ uri: 'file:///cache/incoming/1.jpg', name: '1.jpg', size: 9 }],
      'home',
      '',
      'rename',
      'share',
    );
    expect(spec.source).toBe('share');
    expect(spec.items[0].uri).toBe('file:///cache/incoming/1.jpg');
    expect(spec.title).toBe('1.jpg');
  });
});
