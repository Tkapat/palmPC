export type SearchKind = 'all' | 'file' | 'folder';

export type FileTypeFilter =
  | 'all'
  | 'image'
  | 'video'
  | 'audio'
  | 'doc'
  | 'archive'
  | 'code'
  | 'other';

export const FILE_TYPE_OPTIONS: FileTypeFilter[] = [
  'all',
  'image',
  'video',
  'audio',
  'doc',
  'archive',
  'code',
  'other',
];

const EXTENSIONS: Record<Exclude<FileTypeFilter, 'all'>, string[]> = {
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'bmp', 'svg'],
  video: ['mp4', 'mov', 'mkv', 'webm', 'avi'],
  audio: ['mp3', 'flac', 'wav', 'm4a', 'ogg'],
  doc: ['md', 'txt', 'pdf', 'doc', 'docx', 'csv', 'xls', 'xlsx', 'ppt', 'pptx'],
  archive: ['zip', 'tar', 'gz', 'xz', '7z', 'rar'],
  code: [
    'ts',
    'tsx',
    'js',
    'jsx',
    'kt',
    'rs',
    'py',
    'json',
    'sh',
    'toml',
    'yaml',
    'yml',
    'c',
    'cpp',
    'h',
    'java',
    'html',
    'css',
  ],
  other: [],
};

export function fileTypeOf(name: string): Exclude<FileTypeFilter, 'all'> {
  const extension = name.split('.').pop()?.toLowerCase() ?? '';
  for (const [type, list] of Object.entries(EXTENSIONS)) {
    if (list.includes(extension)) {
      return type as Exclude<FileTypeFilter, 'all'>;
    }
  }
  return 'other';
}

export function matchesSearchFilter(
  entry: { name: string; kind: string },
  kind: SearchKind,
  fileType: FileTypeFilter,
): boolean {
  const isFolder = entry.kind === 'dir';
  if (kind === 'folder') {
    return isFolder;
  }
  if (kind === 'file') {
    if (isFolder) {
      return false;
    }
    return fileType === 'all' || fileTypeOf(entry.name) === fileType;
  }
  return true;
}
