import type { Entry } from '../../api/types';
import type { BatchSpec, PhoneEntry, TransferConflict, TransferKind } from '../../native/types';

export type TransferMode = TransferKind;
export type ConflictChoice = TransferConflict;

function titleFor(names: string[]): string {
  if (names.length === 0) {
    return 'Transfer';
  }
  return names.length === 1 ? names[0] : `${names[0]} and ${names.length - 1} more`;
}

/** Builds a phone → laptop spec; the engine expands folders and streams the bytes in Kotlin. */
export function uploadSpec(
  entries: PhoneEntry[],
  destRoot: string,
  destDir: string,
  mode: TransferMode,
  conflict: ConflictChoice,
): BatchSpec {
  return {
    kind: mode,
    direction: 'phone_to_laptop',
    items: entries.map(entry => ({
      path: entry.path,
      name: entry.name,
      isDir: entry.kind === 'dir',
      size: entry.size,
      mtime_ms: entry.mtime_ms >= 0 ? entry.mtime_ms : undefined,
    })),
    dest: { root: destRoot, path: destDir },
    conflict,
    source: 'ui',
    title: titleFor(entries.map(entry => entry.name)),
  };
}

/** Builds a laptop → phone spec; `destRoot` is a phone folder path such as /sdcard/Download. */
export function downloadSpec(
  root: string,
  entries: Entry[],
  destPhoneDir: string,
  mode: TransferMode,
  conflict: ConflictChoice,
): BatchSpec {
  return {
    kind: mode,
    direction: 'laptop_to_phone',
    items: entries.map(entry => ({
      root,
      path: entry.path,
      name: entry.name,
      isDir: entry.kind === 'dir',
      size: entry.size,
      mtime_ms: entry.mtime_ms,
    })),
    dest: { path: destPhoneDir },
    conflict,
    source: 'ui',
    title: titleFor(entries.map(entry => entry.name)),
  };
}

/** Share-sheet / drag-and-drop intake: already-copied cache URIs → laptop folder. */
export function incomingSpec(
  items: { uri: string; name: string; size: number }[],
  destRoot: string,
  destDir: string,
  conflict: ConflictChoice,
  source: 'share' | 'drop',
): BatchSpec {
  return {
    kind: 'copy',
    direction: 'phone_to_laptop',
    items: items.map(item => ({ uri: item.uri, name: item.name, size: item.size })),
    dest: { root: destRoot, path: destDir },
    conflict,
    source,
    title: titleFor(items.map(item => item.name)),
  };
}
