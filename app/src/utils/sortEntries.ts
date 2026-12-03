export type SortKey = 'name' | 'size' | 'mtime';
export type SortOrder = 'asc' | 'desc';

export interface Sortable {
  name: string;
  size: number;
  mtime_ms: number;
  kind: string;
}

export function sortEntries<T extends Sortable>(
  entries: T[],
  key: SortKey,
  order: SortOrder,
  dirsFirst = true,
): T[] {
  const direction = order === 'asc' ? 1 : -1;
  return [...entries].sort((a, b) => {
    if (dirsFirst) {
      const aDir = a.kind === 'dir' ? 0 : 1;
      const bDir = b.kind === 'dir' ? 0 : 1;
      if (aDir !== bDir) {
        return aDir - bDir;
      }
    }
    if (key === 'name') {
      return a.name.localeCompare(b.name) * direction;
    }
    if (key === 'size') {
      return (a.size - b.size) * direction;
    }
    return (a.mtime_ms - b.mtime_ms) * direction;
  });
}
