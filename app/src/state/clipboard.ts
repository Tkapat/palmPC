import { create } from 'zustand';
import type { SelectionItem } from './selection';

export type ClipboardOp = 'copy' | 'cut';
export type ClipboardSource = 'laptop' | 'phone';

export interface Clipboard {
  op: ClipboardOp;
  source: ClipboardSource;
  root?: string;
  items: SelectionItem[];
}

interface ClipboardState {
  clipboard: Clipboard | null;
  setClipboard: (clipboard: Clipboard) => void;
  clear: () => void;
}

export const useClipboard = create<ClipboardState>(set => ({
  clipboard: null,
  setClipboard: clipboard => set({ clipboard }),
  clear: () => set({ clipboard: null }),
}));
