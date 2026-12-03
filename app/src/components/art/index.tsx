import React from 'react';
import { BrandArt } from '../BrandArt';

interface ArtProps {
  size?: number;
}

/** Laptop with radar rings — used while discovering. */
export function SearchingArt({ size = 220 }: ArtProps) {
  return <BrandArt name="searching" width={size} />;
}

/** Unplugged cable — laptop not reachable. */
export function OfflineArt({ size = 220 }: ArtProps) {
  return <BrandArt name="offline" width={size} />;
}

/** Phone and laptop joined by the Dot. */
export function ConnectedArt({ size = 220 }: ArtProps) {
  return <BrandArt name="connected" width={size} />;
}

/** Open folder with a sparkle — empty folder. */
export function EmptyFolderArt({ size = 200 }: ArtProps) {
  return <BrandArt name="empty-folder" width={size} />;
}

/** Magnifier with a small accent dot — no search results. */
export function NoResultsArt({ size = 200 }: ArtProps) {
  return <BrandArt name="no-results" width={size} />;
}

/** Folder with a lock — storage permission needed. */
export function PermissionArt({ size = 220 }: ArtProps) {
  return <BrandArt name="permission" width={size} />;
}

/** Drawn check with a small spark burst — transfer complete / empty transfers. */
export function TransferDoneArt({ size = 220 }: ArtProps) {
  return <BrandArt name="transfer-done" width={size} />;
}

/** Dashed drop target guide. */
export function DropHereArt({ size = 220 }: ArtProps) {
  return <BrandArt name="drop-here" width={size} />;
}

/** Split-screen walkthrough illustration. */
export function SplitScreenArt({ size = 220 }: ArtProps) {
  return <BrandArt name="split-screen-guide" width={size} />;
}

/** Empty trash illustration. */
export function EmptyTrashArt({ size = 220 }: ArtProps) {
  return <BrandArt name="empty-trash" width={size} />;
}
