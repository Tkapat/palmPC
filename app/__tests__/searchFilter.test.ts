import {
  fileTypeOf,
  matchesSearchFilter,
} from '../src/utils/searchFilter';

describe('search filters', () => {
  const file = (name: string) => ({ name, kind: 'file' });
  const folder = (name: string) => ({ name, kind: 'dir' });

  test('all shows files and folders', () => {
    expect(matchesSearchFilter(file('notes.txt'), 'all', 'all')).toBe(true);
    expect(matchesSearchFilter(folder('Photos'), 'all', 'all')).toBe(true);
  });

  test('file excludes folders and folder excludes files', () => {
    expect(matchesSearchFilter(folder('Photos'), 'file', 'all')).toBe(false);
    expect(matchesSearchFilter(file('notes.txt'), 'folder', 'all')).toBe(false);
    expect(matchesSearchFilter(folder('Photos'), 'folder', 'all')).toBe(true);
  });

  test('file type narrows file results', () => {
    expect(matchesSearchFilter(file('photo.JPG'), 'file', 'image')).toBe(true);
    expect(matchesSearchFilter(file('notes.txt'), 'file', 'image')).toBe(false);
    expect(matchesSearchFilter(file('clip.mp4'), 'file', 'video')).toBe(true);
    expect(matchesSearchFilter(file('main.rs'), 'file', 'code')).toBe(true);
    expect(matchesSearchFilter(file('archive.zip'), 'file', 'archive')).toBe(true);
    expect(matchesSearchFilter(file('unknown.bin'), 'file', 'other')).toBe(true);
    expect(matchesSearchFilter(file('unknown.bin'), 'file', 'all')).toBe(true);
  });

  test('fileTypeOf classifies by extension', () => {
    expect(fileTypeOf('a.png')).toBe('image');
    expect(fileTypeOf('a.flac')).toBe('audio');
    expect(fileTypeOf('a.pdf')).toBe('doc');
    expect(fileTypeOf('a.tar.gz')).toBe('archive');
    expect(fileTypeOf('Makefile')).toBe('other');
  });
});
