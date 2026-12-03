import type { Entry } from './types';
import type { RootInfo } from '../native/types';
import type { PalmApi } from './client';

/** An Entry that remembers which root it came from, so tapping it opens the right storage. */
export interface SearchHit extends Entry {
  root: string;
}

export interface SearchProgress {
  done: number;
  total: number;
  truncated: boolean;
}

export interface SearchEverywhereOptions {
  /** Hard cap on merged hits kept in memory. */
  limit?: number;
  /** How many directories may be listed before the walk stops. */
  maxDirs?: number;
  /** Wall-clock budget for the walk. */
  timeoutMs?: number;
  /** How many directories are listed at once. */
  concurrency?: number;
  /** Called as directories finish, with everything found so far. */
  onPartial?: (hits: SearchHit[], progress: SearchProgress) => void;
  isCancelled?: () => boolean;
}

const PAGE = 1000;
const DEFAULT_MAX_DIRS = 6000;
const DEFAULT_TIMEOUT_MS = 20000;

interface WalkTask {
  root: string;
  path: string;
}

function key(hit: { root: string; path: string }): string {
  return `${hit.root}\u0000${hit.path}`;
}

/**
 * Relevance score for one hit. Lower is better:
 *   0 exact name, 1 exact name without extension, 2 name starts with the query,
 *   3 a word inside the name starts with it, 4 name contains it anywhere.
 */
function score(entry: Entry, needle: string): number {
  const name = entry.name.toLowerCase();
  if (name === needle) {
    return 0;
  }
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  if (stem === needle) {
    return 1;
  }
  if (name.startsWith(needle)) {
    return 2;
  }
  if (stem.startsWith(needle)) {
    return 2;
  }
  const words = stem.split(/[^a-z0-9]+/i).filter(Boolean);
  if (words.some(word => word.startsWith(needle))) {
    return 3;
  }
  return 4;
}

export function rankHits(hits: SearchHit[], query: string): SearchHit[] {
  const needle = query.trim().toLowerCase();
  return [...hits].sort((a, b) => {
    const byScore = score(a, needle) - score(b, needle);
    if (byScore !== 0) {
      return byScore;
    }
    // For equally relevant names, prefer the shorter (tighter) name, then the shallower path.
    if (a.name.length !== b.name.length) {
      return a.name.length - b.name.length;
    }
    const byDepth = a.path.split('/').length - b.path.split('/').length;
    if (byDepth !== 0) {
      return byDepth;
    }
    return a.name.localeCompare(b.name);
  });
}

/**
 * Device-wide name search.
 *
 * The agent's own search walks depth-first with a visited-file budget, so a single rooted call
 * can burn its budget inside one huge folder and miss a shallow match somewhere else. Instead we
 * walk breadth-first from every root with the (cheap) list endpoint: every directory is listed
 * once, names are checked as they appear, and children are queued for the next round. Shallow
 * matches therefore surface in well under a second, and the walk stops on a directory/time
 * budget with `truncated` set instead of pretending the device has no match.
 */
export async function searchEverywhere(
  api: PalmApi,
  roots: RootInfo[],
  query: string,
  options: SearchEverywhereOptions = {},
): Promise<{ hits: SearchHit[]; truncated: boolean }> {
  const q = query.trim().toLowerCase();
  if (!q || roots.length === 0) {
    return { hits: [], truncated: false };
  }
  const limit = options.limit ?? 400;
  const maxDirs = options.maxDirs ?? DEFAULT_MAX_DIRS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const concurrency = Math.max(1, options.concurrency ?? 10);
  const cancelled = () => options.isCancelled?.() ?? false;

  const found = new Map<string, SearchHit>();
  const seen = new Set<string>();
  const queue: WalkTask[] = roots.map(root => ({ root: root.id, path: '' }));
  const deadline = Date.now() + timeoutMs;

  let visited = 0;
  let truncated = false;
  let dirty = false;
  let done = 0;

  const add = (entry: Entry, root: string) => {
    const hit: SearchHit = { ...entry, root };
    const id = key(hit);
    if (!found.has(id) && found.size < limit) {
      found.set(id, hit);
      dirty = true;
    }
  };

  const report = (force = false) => {
    if (!force && !dirty && done % 8 !== 0) {
      return;
    }
    dirty = false;
    options.onPartial?.(rankHits([...found.values()], q), {
      done,
      total: done + queue.length,
      truncated,
    });
  };

  while (queue.length > 0 && !cancelled()) {
    if (visited >= maxDirs || Date.now() > deadline) {
      truncated = true;
      break;
    }
    const batch = queue.splice(0, concurrency);
    await Promise.all(
      batch.map(async task => {
        if (cancelled()) {
          return;
        }
        const id = `${task.root}\u0000${task.path}`;
        if (seen.has(id)) {
          return;
        }
        seen.add(id);
        if (visited >= maxDirs || Date.now() > deadline) {
          truncated = true;
          return;
        }
        visited += 1;
        try {
          const page = await api.list(task.root, {
            path: task.path || undefined,
            limit: PAGE,
            dirsFirst: true,
          });
          page.entries.forEach(entry => {
            if (entry.name.toLowerCase().includes(q)) {
              add(entry, task.root);
            }
            if (entry.kind === 'dir' && !entry.name.startsWith('.')) {
              queue.push({ root: task.root, path: entry.path });
            }
          });
          if (page.next_cursor !== null) {
            truncated = true;
          }
        } catch {
          // Unreadable directories are skipped; the rest of the walk continues.
        }
        done += 1;
        report();
      }),
    );
  }

  if (cancelled()) {
    return { hits: [], truncated };
  }
  report(true);
  return { hits: rankHits([...found.values()], q), truncated };
}
