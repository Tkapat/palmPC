import { create } from 'zustand';

export type BrowserKind = 'laptop' | 'phone';

export interface BrowserLocation {
  root: string | null;
  rootName: string;
  path: string;
  writable: boolean;
}

const emptyLaptop: BrowserLocation = {
  root: null,
  rootName: '',
  path: '',
  writable: false,
};

const emptyPhone: BrowserLocation = {
  root: null,
  rootName: 'This phone',
  path: '',
  writable: true,
};

interface BrowsersState {
  active: BrowserKind;
  laptop: BrowserLocation;
  phone: BrowserLocation;
  /** Bumped after a drop/transfer so both browsers re-list their current folder. */
  refresh: number;
  setActive: (kind: BrowserKind) => void;
  setLaptop: (location: Partial<BrowserLocation>) => void;
  setPhone: (location: Partial<BrowserLocation>) => void;
  bumpRefresh: () => void;
}

/**
 * Where each browser tab currently is. Drop handling uses this as the default destination:
 * whatever folder the user navigated to (possibly with a second finger during the drag) is
 * where the item lands when the drag is released over empty space.
 */
export const useBrowsers = create<BrowsersState>(set => ({
  active: 'laptop',
  laptop: emptyLaptop,
  phone: emptyPhone,
  refresh: 0,
  setActive: active => set({ active }),
  bumpRefresh: () => set(state => ({ refresh: state.refresh + 1 })),
  setLaptop: location =>
    set(state => ({ laptop: { ...state.laptop, ...location } })),
  setPhone: location =>
    set(state => ({ phone: { ...state.phone, ...location } })),
}));

export function locationLabel(location: BrowserLocation): string {
  const parts = [location.rootName, location.path].filter(Boolean);
  return parts.length > 0 ? parts.join(' / ') : 'Home';
}
