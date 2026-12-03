import { sortEntries, type Sortable } from '../src/utils/sortEntries';

const entries: Sortable[] = [
  { name: 'b.txt', size: 20, mtime_ms: 200, kind: 'file' },
  { name: 'A-folder', size: 0, mtime_ms: 50, kind: 'dir' },
  { name: 'a.txt', size: 10, mtime_ms: 300, kind: 'file' },
  { name: 'z-folder', size: 0, mtime_ms: 100, kind: 'dir' },
];

describe('sortEntries', () => {
  it('sorts dirs first then by name ascending', () => {
    const result = sortEntries(entries, 'name', 'asc');
    expect(result.map(item => item.name)).toEqual(['A-folder', 'z-folder', 'a.txt', 'b.txt']);
  });

  it('sorts by size descending', () => {
    const result = sortEntries(entries, 'size', 'desc');
    expect(result.map(item => item.name)).toEqual([
      'A-folder',
      'z-folder',
      'b.txt',
      'a.txt',
    ]);
  });

  it('sorts by modified ascending', () => {
    const result = sortEntries(entries, 'mtime', 'asc');
    expect(result.map(item => item.name)).toEqual([
      'A-folder',
      'z-folder',
      'b.txt',
      'a.txt',
    ]);
  });

  it('can skip dirs-first ordering', () => {
    const result = sortEntries(entries, 'name', 'asc', false);
    expect(result.map(item => item.name)).toEqual(['A-folder', 'a.txt', 'b.txt', 'z-folder']);
  });
});
