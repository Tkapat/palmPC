import { create } from 'zustand';

export type BrowserKey = 'laptop' | 'phone';

export interface SelectionItem {
  id: string;
  name: string;
  kind: 'file' | 'folder';
  path?: string;
  uri?: string;
  size?: number;
}

export interface BrowserSelection {
  mode: 'idle' | 'selecting';
  selected: Record<string, SelectionItem>;
  anchor?: string;
}

const empty = (): BrowserSelection => ({ mode: 'idle', selected: {} });

interface SelectionState {
  browsers: Record<BrowserKey, BrowserSelection>;
  enter: (browser: BrowserKey, item: SelectionItem) => void;
  toggle: (browser: BrowserKey, item: SelectionItem) => void;
  selectAll: (browser: BrowserKey, items: SelectionItem[]) => void;
  clear: (browser: BrowserKey) => void;
}

export const useSelection = create<SelectionState>(set => ({
  browsers: { laptop: empty(), phone: empty() },
  enter: (browser, item) =>
    set(current => ({
      browsers: {
        ...current.browsers,
        [browser]: { mode: 'selecting', selected: { [item.id]: item }, anchor: item.id },
      },
    })),
  toggle: (browser, item) =>
    set(current => {
      const currentBrowser = current.browsers[browser];
      const selected = { ...currentBrowser.selected };
      if (selected[item.id]) {
        delete selected[item.id];
      } else {
        selected[item.id] = item;
      }
      return {
        browsers: {
          ...current.browsers,
          [browser]: {
            ...currentBrowser,
            mode: Object.keys(selected).length > 0 ? 'selecting' : 'idle',
            selected,
            anchor: item.id,
          },
        },
      };
    }),
  selectAll: (browser, items) =>
    set(current => ({
      browsers: {
        ...current.browsers,
        [browser]: {
          mode: items.length > 0 ? 'selecting' : 'idle',
          selected: Object.fromEntries(items.map(item => [item.id, item])),
        },
      },
    })),
  clear: browser =>
    set(current => ({
      browsers: { ...current.browsers, [browser]: empty() },
    })),
}));
