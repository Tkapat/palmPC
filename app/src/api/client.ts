import type { NativeApi, RootInfo } from '../native/types';
import { PalmNativeError } from '../native/types';
import type {
  DevicesResponse,
  Entry,
  HashResponse,
  Job,
  JobInput,
  ListOptions,
  ListResponse,
  SearchResponse,
  Thumbnail,
  TrashResponse,
  UploadInput,
  UploadSession,
} from './types';

export interface ApiEndpoint {
  host: string;
  port: number;
  pin: string;
}

function enc(value: string): string {
  return encodeURIComponent(value);
}

function fsBase(root: string, path = ''): string {
  const base = `/v1/fs/${enc(root)}`;
  if (!path) {
    return base;
  }
  return `${base}/${path.split('/').map(enc).join('/')}`;
}

function query(params: Record<string, string | number | boolean | undefined>): string {
  const parts = Object.entries(params)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${enc(key)}=${enc(String(value))}`);
  return parts.length ? `?${parts.join('&')}` : '';
}

function errorCode(error: unknown): string | null {
  return error instanceof PalmNativeError ? error.code : null;
}

export function createApi(native: NativeApi, endpoint: ApiEndpoint) {
  function json<T>(method: string, path: string, body?: unknown): Promise<T> {
    return native.request<T>(
      endpoint.host,
      endpoint.port,
      endpoint.pin,
      method,
      path,
      body === undefined ? undefined : JSON.stringify(body),
    );
  }

  return {
    endpoint,

    roots(): Promise<RootInfo[]> {
      return native.getRoots(endpoint.host, endpoint.port, endpoint.pin);
    },

    list(root: string, options: ListOptions = {}): Promise<ListResponse> {
      return json<ListResponse>(
        'GET',
        `${fsBase(root)}/list${query({
          path: options.path,
          cursor: options.cursor,
          limit: options.limit,
          sort: options.sort,
          order: options.order,
          dirs_first: options.dirsFirst,
          show_hidden: options.showHidden,
        })}`,
      );
    },

    stat(root: string, path: string): Promise<Entry> {
      return json<Entry>('GET', `${fsBase(root)}/stat${query({ path })}`);
    },

    mkdir(root: string, path: string): Promise<Entry> {
      return json<Entry>('POST', `${fsBase(root)}/mkdir`, { path });
    },

    rename(
      root: string,
      path: string,
      newName: string,
      conflict: 'reject' | 'rename' | 'overwrite' = 'reject',
    ): Promise<Entry> {
      return json<Entry>('POST', `${fsBase(root)}/rename`, {
        path,
        new_name: newName,
        conflict,
      });
    },

    hash(root: string, path: string): Promise<HashResponse> {
      return json<HashResponse>('GET', `${fsBase(root)}/hash${query({ path })}`);
    },

    search(
      root: string,
      q: string,
      options: { path?: string; limit?: number } = {},
    ): Promise<SearchResponse> {
      return json<SearchResponse>(
        'GET',
        `${fsBase(root)}/search${query({
          path: options.path,
          q,
          limit: options.limit,
        })}`,
      );
    },

    createUpload(input: UploadInput): Promise<UploadSession> {
      return json<UploadSession>('POST', '/v1/uploads', input);
    },

    getUpload(uploadId: string): Promise<UploadSession> {
      return json<UploadSession>('GET', `/v1/uploads/${enc(uploadId)}`);
    },

    finishUpload(uploadId: string, sha256: string): Promise<Entry> {
      return json<Entry>('POST', `/v1/uploads/${enc(uploadId)}/finish`, { sha256 });
    },

    cancelUpload(uploadId: string): Promise<void> {
      return json<void>('DELETE', `/v1/uploads/${enc(uploadId)}`);
    },

    uploadFile(sourceUri: string, input: UploadInput): Promise<Entry> {
      return native
        .uploadFile({
          ...endpoint,
          sourceUri,
          root: input.root,
          dir: input.dir,
          name: input.name,
          size: input.size,
          mtimeMs: input.mtime_ms,
          conflict: input.conflict,
        })
        .then(text => JSON.parse(text) as Entry);
    },

    async thumbnail(
      root: string,
      path: string,
      size = 256,
    ): Promise<Thumbnail | null> {
      try {
        const text = await native.getThumbnail(
          endpoint.host,
          endpoint.port,
          endpoint.pin,
          root,
          path,
          size,
        );
        return JSON.parse(text) as Thumbnail;
      } catch (error) {
        if (errorCode(error) === 'not_implemented') {
          return null;
        }
        throw error;
      }
    },

    createJob(input: JobInput): Promise<{ job_id: string; state: string }> {
      return json('POST', '/v1/jobs', input);
    },

    getJob(jobId: string): Promise<Job> {
      return json<Job>('GET', `/v1/jobs/${enc(jobId)}`);
    },

    cancelJob(jobId: string): Promise<{ job_id: string; state: string }> {
      return json('DELETE', `/v1/jobs/${enc(jobId)}`);
    },

    listTrash(
      root: string,
      options: { cursor?: string; limit?: number } = {},
    ): Promise<TrashResponse> {
      return json<TrashResponse>(
        'GET',
        `/v1/trash${query({ root, cursor: options.cursor, limit: options.limit })}`,
      );
    },

    restoreTrash(
      root: string,
      trashId: string,
      conflict: 'reject' | 'rename' | 'overwrite' = 'reject',
    ): Promise<Entry> {
      return json<Entry>('POST', '/v1/trash/restore', {
        root,
        trash_id: trashId,
        conflict,
      });
    },

    emptyTrash(root: string): Promise<void> {
      return json<void>('DELETE', `/v1/trash${query({ root })}`);
    },

    listDevices(): Promise<DevicesResponse> {
      return json<DevicesResponse>('GET', '/v1/devices');
    },

    revokeSelf(): Promise<void> {
      return json<void>('DELETE', '/v1/devices/self');
    },
  };
}

export type PalmApi = ReturnType<typeof createApi>;
