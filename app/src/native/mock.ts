import type {
  DeviceInfo,
  Entry,
  Job,
  JobInput,
  TrashItem,
} from '../api/types';
import { emitNativeEvent, onNativeEvent } from './events';
import type {
  AgentInfo,
  BatchSpec,
  DeviceKeyInfo,
  NativeApi,
  PalmEvent,
  PhoneEntry,
  PhoneRoot,
  RootInfo,
  SharedFile,
  TransferBatch,
  TransferItem,
  TransferSnapshot,
} from './types';
import { PalmNativeError } from './types';

const MOCK_INFO: AgentInfo = {
  agent_id: '0123456789abcdef',
  agent_name: 'Infinity-Laptop',
  proto: '1',
  server_time: new Date().toISOString(),
};

const MOCK_ROOTS: RootInfo[] = [
  {
    id: 'home',
    name: 'Home',
    writable: true,
    free_bytes: 212 * 1024 ** 3,
    total_bytes: 512 * 1024 ** 3,
  },
  {
    id: 'documents',
    name: 'Documents',
    writable: true,
    free_bytes: 212 * 1024 ** 3,
    total_bytes: 512 * 1024 ** 3,
  },
  {
    id: 'media',
    name: 'Media',
    writable: false,
    free_bytes: 212 * 1024 ** 3,
    total_bytes: 512 * 1024 ** 3,
  },
];

const now = () => Date.now();

const PHONE_ROOT = '/storage/emulated/0';
const PHONE_ROOTS: PhoneRoot[] = [
  {
    id: 'internal',
    name: 'Internal storage',
    path: PHONE_ROOT,
    writable: true,
    free_bytes: 74 * 1024 ** 3,
    total_bytes: 128 * 1024 ** 3,
  },
  {
    id: 'downloads',
    name: 'Downloads',
    path: `${PHONE_ROOT}/Downloads`,
    writable: true,
    free_bytes: 74 * 1024 ** 3,
    total_bytes: 128 * 1024 ** 3,
  },
];

const phoneEntry = (
  path: string,
  kind: 'file' | 'dir',
  size = 0,
): PhoneEntry => ({
  name: path.split('/').pop() ?? path,
  path,
  kind,
  size,
  mtime_ms: now() - 86_400_000,
});

const phoneFiles: PhoneEntry[] = [
  phoneEntry(`${PHONE_ROOT}/Documents`, 'dir'),
  phoneEntry(`${PHONE_ROOT}/Downloads`, 'dir'),
  phoneEntry(`${PHONE_ROOT}/Pictures`, 'dir'),
  phoneEntry(`${PHONE_ROOT}/DCIM`, 'dir'),
  phoneEntry(`${PHONE_ROOT}/notes.txt`, 'file', 1280),
  phoneEntry(`${PHONE_ROOT}/Documents/ideas.md`, 'file', 2048),
  phoneEntry(`${PHONE_ROOT}/Pictures/screenshot.png`, 'file', 480_000),
];

const phoneChildren = (path: string): PhoneEntry[] =>
  phoneFiles.filter(entry => {
    const at = entry.path.lastIndexOf('/');
    return (at > 0 ? entry.path.slice(0, at) : '') === path;
  });

function file(path: string, size = 4096): Entry {
  const name = path.split('/').pop() ?? path;
  return { name, path, kind: 'file', size, mtime_ms: now() - 86_400_000 };
}

function dir(path: string): Entry {
  const name = path.split('/').pop() ?? path;
  return { name, path, kind: 'dir', size: 0, mtime_ms: now() - 86_400_000 };
}

export interface MockNativeApi extends NativeApi {
  connectDemo(): void;
  disconnectDemo(): void;
  failNext(message: string): void;
}

interface MockPairingLink {
  host: string;
  port: number;
  fp: string;
  name: string;
  exp: number;
}

const PAIRING_PREFIX = 'palmpc://pair?';
const BASE64URL_43 = /^[A-Za-z0-9_-]{43}$/;

function parseMockPairing(uri: string): MockPairingLink {
  const text = uri.trim();
  if (!text.startsWith(PAIRING_PREFIX)) {
    throw new PalmNativeError('invalid_request', 'not a palmPC pairing link');
  }
  const query: Record<string, string> = {};
  for (const part of text.slice(PAIRING_PREFIX.length).split('&')) {
    if (!part) {
      continue;
    }
    const at = part.indexOf('=');
    const key = decodeURIComponent(at < 0 ? part : part.slice(0, at));
    const value = decodeURIComponent(at < 0 ? '' : part.slice(at + 1));
    query[key] = value;
  }
  if (query.v !== '1') {
    throw new PalmNativeError('invalid_request', 'unsupported pairing link version');
  }
  const host = (query.ip ?? '').trim();
  const port = Number(query.port);
  const fp = query.fp ?? '';
  const sec = query.sec ?? '';
  const exp = Number(query.exp);
  if (!host) {
    throw new PalmNativeError('invalid_request', 'pairing link has no ip');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new PalmNativeError('invalid_request', 'pairing link has no valid port');
  }
  if (!BASE64URL_43.test(fp)) {
    throw new PalmNativeError('invalid_request', 'pairing fp must be 43 base64url characters');
  }
  if (!BASE64URL_43.test(sec)) {
    throw new PalmNativeError('invalid_request', 'pairing sec must be 32 bytes');
  }
  if (!Number.isFinite(exp)) {
    throw new PalmNativeError('invalid_request', 'pairing link has no exp');
  }
  if (Date.now() / 1000 >= exp) {
    throw new PalmNativeError('pairing_expired', 'the pairing window has closed');
  }
  return { host, port, fp, name: query.name ?? '', exp };
}

const NO_ROUTE = Symbol('no-route');

function delay<T>(value: T, ms: number): Promise<T> {
  return new Promise(resolve => setTimeout(() => resolve(value), ms));
}

function parseQuery(search: string): Record<string, string> {
  if (!search) {
    return {};
  }
  return Object.fromEntries(
    search
      .replace(/^\?/, '')
      .split('&')
      .filter(Boolean)
      .map(pair => {
        const [key, value = ''] = pair.split('=');
        return [decodeURIComponent(key), decodeURIComponent(value)];
      }),
  );
}

function parsePath(path: string): { pathname: string; query: Record<string, string> } {
  const at = path.indexOf('?');
  return at < 0
    ? { pathname: path, query: {} }
    : { pathname: path.slice(0, at), query: parseQuery(path.slice(at)) };
}

export function createMockNative(): MockNativeApi {
  let nextFailure: string | null = null;
  let pendingPairing: MockPairingLink | null = null;
  let discoveryTimer: ReturnType<typeof setTimeout> | null = null;

  interface MockBatch {
    batch: TransferBatch;
    items: TransferItem[];
    timer: ReturnType<typeof setTimeout> | null;
    cursor: number;
  }
  const batches = new Map<string, MockBatch>();

  const emitBatch = (entry: MockBatch) =>
    emitNativeEvent({ type: 'transfer/batch', batch: { ...entry.batch } });
  const emitItem = (item: TransferItem) =>
    emitNativeEvent({ type: 'transfer/item', item: { ...item } });

  const terminal = (state: TransferBatch['state']) =>
    state === 'done' ||
    state === 'done_with_errors' ||
    state === 'failed' ||
    state === 'cancelled';

  const finish = (entry: MockBatch) => {
    if (terminal(entry.batch.state)) {
      return;
    }
    const failed = entry.items.filter(item => item.state === 'failed');
    const allFailed = failed.length === entry.items.length && entry.items.length > 0;
    entry.batch.state = allFailed ? 'failed' : failed.length > 0 ? 'done_with_errors' : 'done';
    entry.batch.finishedAt = Date.now();
    entry.batch.speedBps = 0;
    entry.batch.etaSec = -1;
    emitBatch(entry);
    emitNativeEvent({ type: 'transfer/finished', batch: { ...entry.batch } });
  };

  const recalc = (entry: MockBatch) => {
    const files = entry.items.filter(item => !item.isDir);
    entry.batch.filesTotal = files.length;
    entry.batch.filesDone = files.filter(
      item => item.state === 'done' || item.state === 'done_source_kept',
    ).length;
    entry.batch.bytesTotal = files.reduce((total, item) => total + item.size, 0);
    entry.batch.bytesDone = files.reduce(
      (total, item) => total + Math.min(item.bytesDone, item.size),
      0,
    );
    entry.batch.failedCount = files.filter(item => item.state === 'failed').length;
  };

  const step = (entry: MockBatch) => {
    entry.timer = null;
    if (entry.batch.state !== 'running') {
      return;
    }
    const pending = entry.items.findIndex(
      item => item.state === 'queued' || item.state === 'needs_source',
    );
    if (pending < 0) {
      finish(entry);
      return;
    }
    const item = entry.items[pending];
    if (item.size > 0 && item.bytesDone < item.size) {
      item.state = 'running';
      item.bytesDone = item.size;
      emitItem(item);
      recalc(entry);
      entry.batch.speedBps = 4_800_000;
      entry.batch.etaSec = 1;
      emitBatch(entry);
      entry.timer = setTimeout(() => step(entry), 250);
      return;
    }
    item.state = 'done';
    item.bytesDone = item.size;
    emitItem(item);
    recalc(entry);
    emitBatch(entry);
    entry.timer = setTimeout(() => step(entry), 120);
  };

  const kick = (entry: MockBatch) => {
    if (entry.timer || entry.batch.state !== 'running') {
      return;
    }
    entry.timer = setTimeout(() => step(entry), 120);
  };

  const batchFor = (batchId: string): MockBatch => {
    const entry = batches.get(batchId);
    if (!entry) {
      throw new PalmNativeError('not_found', 'no such batch');
    }
    return entry;
  };

  const snapshot = (): TransferSnapshot => ({
    batches: [...batches.values()].map(entry => ({ ...entry.batch })),
    items: [...batches.values()].flatMap(entry => entry.items.map(item => ({ ...item }))),
  });

  const files: Record<string, Entry[]> = {
    home: [
      dir('Documents'),
      dir('Photos'),
      dir('Documents/Projects'),
      file('Documents/budget.csv', 9000),
      file('Photos/photo.jpg', 2_400_000),
      file('notes.txt', 1280),
      file('todo.md', 420),
      file('clip.mp4', 18_000_000),
    ],
    documents: [dir('Projects'), file('budget.csv', 9000)],
    media: [file('photo.jpg', 2_400_000)],
  };
  const uploads = new Map<
    string,
    { root: string; dir: string; name: string; size: number; offset: number; chunk: number }
  >();
  const jobs = new Map<string, Job>();
  const trash: TrashItem[] = [
    {
      trash_id: 'trash-1',
      root: 'home',
      original_path: 'old-draft.txt',
      name: 'old-draft.txt',
      kind: 'file',
      size: 2048,
      mtime_ms: now() - 172_800_000,
      deleted_ms: now() - 3_600_000,
      deleted_by: '0123456789abcdef',
    },
  ];
  const devices: DeviceInfo[] = [
    {
      device_id: '0123456789abcdef',
      name: 'This phone',
      paired_ms: now() - 86_400_000,
      last_seen_ms: now(),
      current: true,
    },
    {
      device_id: 'fedcba9876543210',
      name: 'Old tablet',
      paired_ms: now() - 604_800_000,
      last_seen_ms: now() - 86_400_000,
      current: false,
    },
  ];

  const maybeFail = () => {
    if (nextFailure) {
      const message = nextFailure;
      nextFailure = null;
      throw new PalmNativeError('mock_failure', message);
    }
  };

  const rootEntries = (root: string): Entry[] => {
    if (!files[root]) {
      throw new PalmNativeError('not_found', `no root ${root}`);
    }
    return files[root];
  };

  const children = (root: string, path: string): Entry[] => {
    const prefix = path ? `${path}/` : '';
    return rootEntries(root).filter(entry => {
      if (!entry.path.startsWith(prefix)) {
        return false;
      }
      return !entry.path.slice(prefix.length).includes('/');
    });
  };

  const findEntry = (root: string, path: string): Entry | undefined =>
    rootEntries(root).find(entry => entry.path === path);

  const addEntry = (root: string, entry: Entry) => {
    const entries = rootEntries(root);
    const existing = entries.findIndex(item => item.path === entry.path);
    if (existing >= 0) {
      entries[existing] = entry;
    } else {
      entries.push(entry);
    }
  };

  const removeEntry = (root: string, path: string) => {
    files[root] = rootEntries(root).filter(
      entry => entry.path !== path && !entry.path.startsWith(`${path}/`),
    );
  };

  const baseName = (path: string) => path.split('/').pop() ?? path;
  const parentPath = (path: string) =>
    path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';

  const routeFs = (method: string, pathname: string, body: unknown, query: Record<string, string>): unknown => {
    const match = /^\/v1\/fs\/([^/]+)\/(list|stat|mkdir|rename|hash|search|thumb)$/.exec(pathname);
    if (!match) {
      return NO_ROUTE;
    }
    const root = decodeURIComponent(match[1]);
    const op = match[2];
    const path = query.path ?? '';
    if (op === 'list') {
      const entries = children(root, path)
        .filter(entry => query.show_hidden === 'true' || !entry.name.startsWith('.'))
        .sort((a, b) => a.name.localeCompare(b.name));
      return { entries, next_cursor: null, skipped_count: 0 };
    }
    if (op === 'stat') {
      const entry = findEntry(root, path);
      if (!entry) {
        throw new PalmNativeError('not_found', 'no such path');
      }
      return entry;
    }
    if (op === 'mkdir') {
      const input = body as { path: string };
      const existing = findEntry(root, input.path);
      if (existing) {
        if (existing.kind !== 'dir') {
          throw new PalmNativeError('exists', 'target exists');
        }
        return existing;
      }
      const created = dir(input.path);
      addEntry(root, created);
      return created;
    }
    if (op === 'rename') {
      const input = body as { path: string; new_name: string };
      const entry = findEntry(root, input.path);
      if (!entry) {
        throw new PalmNativeError('not_found', 'no such path');
      }
      const nextPath = parentPath(entry.path)
        ? `${parentPath(entry.path)}/${input.new_name}`
        : input.new_name;
      if (findEntry(root, nextPath)) {
        throw new PalmNativeError('exists', 'target exists');
      }
      removeEntry(root, entry.path);
      const renamed = { ...entry, name: input.new_name, path: nextPath };
      addEntry(root, renamed);
      return renamed;
    }
    if (op === 'hash') {
      const entry = findEntry(root, path);
      if (!entry || entry.kind !== 'file') {
        throw new PalmNativeError('invalid_request', 'not a regular file');
      }
      const digest = Array.from({ length: 64 }, (_, index) =>
        '0123456789abcdef'[(index + entry.size + entry.name.length) % 16],
      ).join('');
      return { sha256: digest, size: entry.size, mtime_ms: entry.mtime_ms };
    }
    if (op === 'search') {
      const q = (query.q ?? '').toLowerCase();
      const entries = rootEntries(root)
        .filter(entry => entry.path.toLowerCase().includes(q))
        .sort((a, b) => a.path.localeCompare(b.path))
        .slice(0, Number(query.limit ?? 100));
      return { entries, truncated: false, skipped_count: 0 };
    }
    throw new PalmNativeError('not_implemented', 'thumbnails unavailable in mock');
  };

  const routeJobs = (method: string, pathname: string, body: unknown): unknown => {
    if (method === 'POST' && pathname === '/v1/jobs') {
      const input = body as JobInput;
      const jobId = `job-${jobs.size + 1}`;
      const items = input.items.map(item => ({
        path: item.path,
        state: 'done' as const,
      }));
      if (input.op === 'delete') {
        for (const item of input.items) {
          const root = input.root;
          const entry = findEntry(root, item.path);
          if (entry) {
            trash.unshift({
              trash_id: `trash-${trash.length + 1}`,
              root,
              original_path: entry.path,
              name: entry.name,
              kind: entry.kind,
              size: entry.size,
              mtime_ms: entry.mtime_ms,
              deleted_ms: now(),
              deleted_by: '0123456789abcdef',
            });
            removeEntry(root, entry.path);
          }
        }
      }
      if (input.op === 'copy' || input.op === 'move') {
        const destRoot = input.dest_root ?? input.root;
        for (const item of input.items) {
          const entry = findEntry(input.root, item.path);
          if (!entry) {
            continue;
          }
          const dest = input.dest_dir
            ? `${input.dest_dir}/${baseName(entry.path)}`
            : baseName(entry.path);
          addEntry(destRoot, { ...entry, path: dest, name: baseName(dest) });
          if (input.op === 'move') {
            removeEntry(input.root, entry.path);
          }
        }
      }
      const job: Job = {
        job_id: jobId,
        op: input.op,
        state: 'done',
        created_ms: now(),
        started_ms: now(),
        finished_ms: now(),
        progress: {
          files_total: input.items.length,
          files_done: input.items.length,
          bytes_total: input.items.length * 4096,
          bytes_done: input.items.length * 4096,
        },
        items,
      };
      jobs.set(jobId, job);
      return { job_id: jobId, state: 'queued' };
    }
    const match = /^\/v1\/jobs\/([^/]+)$/.exec(pathname);
    if (!match) {
      return NO_ROUTE;
    }
    const job = jobs.get(decodeURIComponent(match[1]));
    if (!job) {
      throw new PalmNativeError('not_found', 'no such job');
    }
    if (method === 'DELETE') {
      job.state = 'cancelled';
      return { job_id: job.job_id, state: job.state };
    }
    return job;
  };

  const routeUploads = (method: string, pathname: string, body: unknown): unknown => {
    if (method === 'POST' && pathname === '/v1/uploads') {
      const input = body as {
        root: string;
        dir: string;
        name: string;
        size: number;
      };
      const uploadId = `upload-${uploads.size + 1}`;
      uploads.set(uploadId, {
        root: input.root,
        dir: input.dir,
        name: input.name,
        size: input.size,
        offset: 0,
        chunk: 8 * 1024 * 1024,
      });
      return { upload_id: uploadId, offset: 0, chunk_size: 8 * 1024 * 1024 };
    }
    const match = /^\/v1\/uploads\/([^/]+)(\/finish)?$/.exec(pathname);
    if (!match) {
      return NO_ROUTE;
    }
    const uploadId = decodeURIComponent(match[1]);
    const session = uploads.get(uploadId);
    if (!session) {
      throw new PalmNativeError('not_found', 'no such upload');
    }
    if (method === 'DELETE') {
      uploads.delete(uploadId);
      return undefined;
    }
    if (match[2]) {
      const dest = session.dir ? `${session.dir}/${session.name}` : session.name;
      const entry = file(dest, session.size);
      addEntry(session.root, entry);
      uploads.delete(uploadId);
      return entry;
    }
    return {
      upload_id: uploadId,
      offset: session.offset,
      size: session.size,
      chunk_size: session.chunk,
      state: 'active',
    };
  };

  const routeTrash = (method: string, pathname: string, body: unknown, query: Record<string, string>): unknown => {
    if (pathname === '/v1/trash' && method === 'GET') {
      const root = query.root ?? '';
      return {
        items: trash.filter(item => !root || item.root === root),
        next_cursor: null,
      };
    }
    if (pathname === '/v1/trash' && method === 'DELETE') {
      const root = query.root ?? '';
      for (let index = trash.length - 1; index >= 0; index -= 1) {
        if (!root || trash[index].root === root) {
          trash.splice(index, 1);
        }
      }
      return undefined;
    }
    if (pathname === '/v1/trash/restore' && method === 'POST') {
      const input = body as { root: string; trash_id: string };
      const index = trash.findIndex(item => item.trash_id === input.trash_id);
      if (index < 0) {
        throw new PalmNativeError('not_found', 'no such trash item');
      }
      const item = trash[index];
      const entry: Entry = {
        name: item.name,
        path: item.original_path,
        kind: item.kind,
        size: item.size,
        mtime_ms: item.mtime_ms,
      };
      addEntry(item.root, entry);
      trash.splice(index, 1);
      return entry;
    }
    return NO_ROUTE;
  };

  const routeDevices = (method: string, pathname: string): unknown => {
    if (pathname === '/v1/devices' && method === 'GET') {
      return { devices };
    }
    if (pathname === '/v1/devices/self' && method === 'DELETE') {
      const current = devices.findIndex(device => device.current);
      if (current >= 0) {
        devices.splice(current, 1);
      }
      return undefined;
    }
    return NO_ROUTE;
  };

  return {
    async ensureDeviceKey(): Promise<DeviceKeyInfo> {
      await delay(null, 40);
      maybeFail();
      return {
        fingerprint: '5mJ0b2z7Yl6h1X8k9Qp3rT4vW2sA0cE7gI9kM1nO8pQ',
        deviceId: '0123456789abcdef',
      };
    },

    async preparePairing(qrUri) {
      await delay(null, 80);
      maybeFail();
      const link = parseMockPairing(qrUri);
      pendingPairing = link;
      return {
        sas: '482913',
        sas_display: '482 913',
        server_fp: link.fp,
        host: link.host,
        port: link.port,
        agent_name: link.name || MOCK_INFO.agent_name,
      };
    },

    async completePairing(_deviceName) {
      await delay(null, 300);
      maybeFail();
      const link = pendingPairing;
      pendingPairing = null;
      if (!link) {
        throw new PalmNativeError('invalid_request', 'no pairing is in progress');
      }
      return {
        agent_id: MOCK_INFO.agent_id,
        agent_name: link.name || MOCK_INFO.agent_name,
        proto: '1' as const,
        fp: link.fp,
        host: link.host,
        port: 47820,
      };
    },

    async startDiscovery() {
      await delay(null, 20);
      maybeFail();
      if (discoveryTimer) {
        clearTimeout(discoveryTimer);
      }
      emitNativeEvent({ type: 'connection/state', state: 'DISCOVERING' });
      discoveryTimer = setTimeout(() => {
        discoveryTimer = null;
        emitNativeEvent({
          type: 'discovery/found',
          agent: MOCK_INFO,
          host: '127.0.0.1',
          port: 47820,
          source: 'mock',
        });
        emitNativeEvent({
          type: 'connection/state',
          state: 'CONNECTED',
          agent: MOCK_INFO,
          source: 'mock',
          endpoint: { host: '127.0.0.1', port: 47820 },
          pin: 'mock-pin',
        });
      }, 300);
      return { paired: 1 };
    },

    async stopDiscovery() {
      if (discoveryTimer) {
        clearTimeout(discoveryTimer);
        discoveryTimer = null;
      }
      emitNativeEvent({ type: 'connection/state', state: 'NO_AGENT' });
    },

    async connectManual(host, port) {
      await delay(null, 120);
      maybeFail();
      if (!host) {
        throw new PalmNativeError('invalid_request', 'host is required');
      }
      emitNativeEvent({
        type: 'connection/state',
        state: 'CONNECTED',
        agent: MOCK_INFO,
        source: 'manual',
        endpoint: { host, port },
        pin: 'mock-pin',
      });
      return { ...MOCK_INFO, fp: 'mock-pin', host, port };
    },

    async getInfo(_host, _port, pin): Promise<AgentInfo> {
      await delay(null, 120);
      maybeFail();
      if (!pin) {
        throw new PalmNativeError('tls_error', 'missing server pin');
      }
      return MOCK_INFO;
    },

    async getRoots(_host, _port, pin): Promise<RootInfo[]> {
      await delay(null, 160);
      maybeFail();
      if (!pin) {
        throw new PalmNativeError('tls_error', 'missing server pin');
      }
      return MOCK_ROOTS;
    },

    async request<T>(
      _host: string,
      _port: number,
      pin: string,
      method: string,
      path: string,
      body?: string,
    ): Promise<T> {
      await delay(null, 90);
      maybeFail();
      if (!pin) {
        throw new PalmNativeError('tls_error', 'missing server pin');
      }
      const upper = method.toUpperCase();
      const { pathname, query } = parsePath(path);
      const parsedBody = body ? (JSON.parse(body) as unknown) : undefined;
      if (pathname === '/v1/info') {
        return MOCK_INFO as T;
      }
      if (pathname === '/v1/roots') {
        return { roots: MOCK_ROOTS } as T;
      }
      if (pathname === '/v1/health') {
        return { ok: true } as T;
      }
      const fsResult = routeFs(upper, pathname, parsedBody, query);
      if (fsResult !== NO_ROUTE) {
        return fsResult as T;
      }
      const jobResult = routeJobs(upper, pathname, parsedBody);
      if (jobResult !== NO_ROUTE) {
        return jobResult as T;
      }
      const uploadResult = routeUploads(upper, pathname, parsedBody);
      if (uploadResult !== NO_ROUTE) {
        return uploadResult as T;
      }
      const trashResult = routeTrash(upper, pathname, parsedBody, query);
      if (trashResult !== NO_ROUTE) {
        return trashResult as T;
      }
      const deviceResult = routeDevices(upper, pathname);
      if (deviceResult !== NO_ROUTE) {
        return deviceResult as T;
      }
      if (upper === 'POST' && body) {
        return { accepted: true } as T;
      }
      throw new PalmNativeError('not_found', `mock has no route for ${method} ${path}`);
    },

    async hapticsPlay(): Promise<void> {
      return undefined;
    },

    async setSecureScreen(_enabled: boolean): Promise<void> {
      return undefined;
    },

    async sourcesPending() {
      return [];
    },

    async sourcesDiscard(_handleId: string) {
      await delay(null, 10);
    },

    async sourcesFinish(_handleId: string, _deleteOriginals: boolean) {
      await delay(null, 10);
      return { deleted: 0, kept: 0, failed: 0 };
    },

    async startDrag(_label: string, _count: number, _sessionId: string) {
      await delay(null, 5);
    },

    async copyLocal(sources, _destDir, _mode) {
      await delay(null, 30);
      return { copied: sources.length, failed: 0, kept: 0 };
    },

    async pickFile() {
      await delay(null, 80);
      maybeFail();
      return {
        uri: 'content://mock/photo.jpg',
        name: 'photo.jpg',
        size: 2_400_000,
        mtimeMs: now() - 3_600_000,
      };
    },

    async hasAllFilesAccess() {
      await delay(null, 20);
      return true;
    },

    async openAllFilesSettings() {
      await delay(null, 20);
      return true;
    },

    async getPhoneRoots() {
      await delay(null, 40);
      maybeFail();
      return PHONE_ROOTS;
    },

    async listPhoneDir(path, offset, limit) {
      await delay(null, 80);
      maybeFail();
      const ordered = phoneChildren(path).sort((a, b) => {
        if (a.kind !== b.kind) {
          return a.kind === 'dir' ? -1 : 1;
        }
        return a.kind === 'dir'
          ? a.name.localeCompare(b.name)
          : b.mtime_ms - a.mtime_ms || a.name.localeCompare(b.name);
      });
      const start = Math.max(0, offset);
      const page = ordered.slice(start, start + Math.max(1, limit));
      const next = start + page.length;
      return { path, entries: page, next_offset: next < ordered.length ? next : null };
    },

    async createPhoneDir(path) {
      await delay(null, 60);
      maybeFail();
      phoneFiles.push(phoneEntry(path, 'dir'));
    },

    async ensurePhoneDir(path) {
      await delay(null, 60);
      maybeFail();
      if (!phoneFiles.some(entry => entry.path === path)) {
        phoneFiles.push(phoneEntry(path, 'dir'));
      }
    },

    async deletePhonePath(path) {
      await delay(null, 60);
      maybeFail();
      for (let index = phoneFiles.length - 1; index >= 0; index -= 1) {
        if (phoneFiles[index].path === path || phoneFiles[index].path.startsWith(`${path}/`)) {
          phoneFiles.splice(index, 1);
        }
      }
    },

    async searchPhone(rootPath, query, limit) {
      await delay(null, 120);
      maybeFail();
      const needle = query.trim().toLowerCase();
      if (!needle) {
        return { entries: [], truncated: false };
      }
      const ordered = phoneFiles
        .filter(entry => entry.path.startsWith(rootPath))
        .filter(entry => entry.name.toLowerCase().includes(needle))
        .sort((a, b) => {
          const aPrefix = a.name.toLowerCase().startsWith(needle) ? 0 : 1;
          const bPrefix = b.name.toLowerCase().startsWith(needle) ? 0 : 1;
          if (aPrefix !== bPrefix) {
            return aPrefix - bPrefix;
          }
          if (a.kind !== b.kind) {
            return a.kind === 'dir' ? -1 : 1;
          }
          return a.name.localeCompare(b.name);
        });
      return {
        entries: ordered.slice(0, Math.max(1, limit)),
        truncated: ordered.length > limit,
      };
    },

    async getPhoneFileUri(path): Promise<SharedFile> {
      await delay(null, 30);
      maybeFail();
      const entry = phoneFiles.find(item => item.path === path);
      if (!entry || entry.kind !== 'file') {
        throw new PalmNativeError('not_found', 'no such phone file');
      }
      return {
        uri: `content://mock.fileprovider/phone${path}`,
        mime: entry.name.endsWith('.md') ? 'text/markdown' : 'application/octet-stream',
        name: entry.name,
      };
    },

    async downloadLaptopFile(_host, _port, pin, _root, path, name): Promise<SharedFile> {
      await delay(null, 300);
      maybeFail();
      if (!pin) {
        throw new PalmNativeError('tls_error', 'missing server pin');
      }
      return {
        uri: `content://mock.fileprovider/cache/${encodeURIComponent(path)}`,
        mime: name.endsWith('.md') ? 'text/markdown' : 'application/octet-stream',
        name,
      };
    },

    async downloadLaptopFileTo(_host, _port, pin, _root, _path, destPath) {
      await delay(null, 200);
      maybeFail();
      if (!pin) {
        throw new PalmNativeError('tls_error', 'missing server pin');
      }
      return { path: destPath, size: 4096 };
    },

    async openFileUri(_uri, _mime) {
      await delay(null, 20);
      return { opened: true };
    },

    async shareFileUri(_uri, _mime, _title) {
      await delay(null, 20);
      return { shared: true };
    },

    async uploadFile(request) {
      await delay(null, 400);
      maybeFail();
      if (!request.pin) {
        throw new PalmNativeError('tls_error', 'missing server pin');
      }
      const dest = request.dir ? `${request.dir}/${request.name}` : request.name;
      if (findEntry(request.root, dest)) {
        if ((request.conflict ?? 'reject') === 'reject') {
          throw new PalmNativeError('exists', 'target exists');
        }
      }
      const entry = file(dest, request.size);
      addEntry(request.root, entry);
      return JSON.stringify(entry);
    },

    async getThumbnail() {
      await delay(null, 60);
      throw new PalmNativeError('not_implemented', 'thumbnails unavailable in mock');
    },

    async transfersEnqueue(spec: BatchSpec) {
      await delay(null, 40);
      maybeFail();
      if (spec.items.length === 0) {
        throw new PalmNativeError('invalid_request', 'empty batch');
      }
      const batchId = `mock-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6)}`;
      const destPath =
        spec.dest.path +
        (spec.dest.createFolder
          ? `${spec.dest.path ? '/' : ''}${spec.dest.createFolder}`
          : '');
      const items: TransferItem[] = spec.items.map((item, index) => {
        const srcPath = item.path ?? item.uri ?? '';
        const name = item.name ?? srcPath.split('/').pop() ?? `file-${index}`;
        return {
          id: `${batchId}-${index}`,
          batchId,
          name,
          state: 'queued',
          bytesDone: 0,
          size: item.size ?? (item.isDir ? 0 : 1_000_000),
          errorCode: null,
          isDir: item.isDir ?? false,
          srcRoot: item.root ?? null,
          srcPath,
          dstRoot: spec.dest.root ?? null,
          dstPath: destPath ? `${destPath}/${name}` : name,
          mtimeMs: item.mtime_ms ?? -1,
          attempts: 0,
        };
      });
      const batch: TransferBatch = {
        batchId,
        title: spec.title ?? (items[0]?.name ?? 'Transfer'),
        direction: spec.direction,
        kind: spec.kind,
        state: 'running',
        conflict: spec.conflict,
        source: spec.source,
        destRoot: spec.dest.root ?? null,
        destPath,
        sourceDeletable: spec.kind === 'move' && spec.direction === 'phone_to_laptop',
        filesDone: 0,
        filesTotal: 0,
        bytesDone: 0,
        bytesTotal: 0,
        failedCount: 0,
        speedBps: 0,
        etaSec: -1,
        createdAt: Date.now(),
        finishedAt: null,
      };
      const entry: MockBatch = { batch, items, timer: null, cursor: 0 };
      batches.set(batchId, entry);
      recalc(entry);
      emitNativeEvent({ type: 'transfer/items', batchId, items: items.map(i => ({ ...i })) });
      emitBatch(entry);
      kick(entry);
      return batchId;
    },

    async transfersPause(batchId) {
      await delay(null, 30);
      const entry = batchFor(batchId);
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      entry.batch.state = 'paused';
      entry.batch.speedBps = 0;
      emitBatch(entry);
    },

    async transfersResume(batchId) {
      await delay(null, 30);
      const entry = batchFor(batchId);
      entry.batch.state = 'running';
      emitBatch(entry);
      kick(entry);
    },

    async transfersCancel(batchId) {
      await delay(null, 30);
      const entry = batchFor(batchId);
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      entry.items.forEach(item => {
        if (item.state !== 'done' && item.state !== 'done_source_kept') {
          item.state = 'cancelled';
          emitItem(item);
        }
      });
      entry.batch.state = 'cancelled';
      entry.batch.speedBps = 0;
      entry.batch.etaSec = -1;
      emitBatch(entry);
      emitNativeEvent({ type: 'transfer/finished', batch: { ...entry.batch } });
    },

    async transfersRetryFailed(batchId) {
      await delay(null, 30);
      const entry = batchFor(batchId);
      entry.items.forEach(item => {
        if (item.state === 'failed') {
          item.state = 'queued';
          item.bytesDone = 0;
          item.attempts += 1;
          emitItem(item);
        }
      });
      entry.batch.state = 'running';
      entry.batch.finishedAt = null;
      emitBatch(entry);
      kick(entry);
    },

    async transfersClearFinished() {
      await delay(null, 30);
      [...batches.values()].forEach(entry => {
        if (terminal(entry.batch.state)) {
          batches.delete(entry.batch.batchId);
        }
      });
      emitNativeEvent({ type: 'transfer/cleared' });
    },

    async transfersResolveConflict(itemId, action, applyToBatch) {
      await delay(null, 30);
      const entries = [...batches.values()];
      const owner = entries.find(entry => entry.items.some(item => item.id === itemId));
      if (!owner) {
        throw new PalmNativeError('not_found', 'no such transfer');
      }
      const targets = applyToBatch
        ? owner.items.filter(item => item.state === 'needs_decision')
        : owner.items.filter(item => item.id === itemId);
      targets.forEach(item => {
        if (action === 'skip') {
          item.state = 'cancelled';
        } else {
          item.state = 'queued';
          item.bytesDone = 0;
          if (action === 'rename') {
            item.name = `copy of ${item.name}`;
          }
        }
        emitItem(item);
      });
      owner.batch.state = 'running';
      recalc(owner);
      emitBatch(owner);
      kick(owner);
    },

    async transfersDeleteOriginals(batchId) {
      await delay(null, 40);
      const entry = batchFor(batchId);
      if (!entry.batch.sourceDeletable) {
        return 0;
      }
      const deletable = entry.items.filter(
        item => !item.isDir && (item.state === 'done' || item.state === 'done_source_kept'),
      );
      deletable.forEach(item => {
        item.state = 'done_source_kept';
        emitItem(item);
      });
      entry.batch.sourceDeletable = false;
      emitBatch(entry);
      return deletable.length;
    },

    async transfersSnapshot() {
      return snapshot();
    },

    subscribe(listener: (event: PalmEvent) => void): () => void {
      return onNativeEvent(listener);
    },

    connectDemo(): void {
      emitNativeEvent({
        type: 'connection/state',
        state: 'CONNECTED',
        agent: MOCK_INFO,
        source: 'mock',
      });
    },

    disconnectDemo(): void {
      emitNativeEvent({ type: 'connection/state', state: 'NO_AGENT' });
    },

    failNext(message: string): void {
      nextFailure = message;
    },
  };
}
