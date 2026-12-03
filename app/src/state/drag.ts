import { create } from 'zustand';
import type { Entry } from '../api/types';
import type { IncomingItem, PhoneEntry } from '../native/types';

export type DropDestination =
  | { kind: 'laptop'; root: string; path: string; label: string; writable?: boolean }
  | { kind: 'phone'; path: string; label: string };

export interface DropSourceLaptop {
  kind: 'laptop';
  root: string;
  entries: Entry[];
  label: string;
}

export interface DropSourcePhone {
  kind: 'phone';
  entries: PhoneEntry[];
  label: string;
}

export interface DropSourceIncoming {
  kind: 'incoming';
  handleId: string;
  items: IncomingItem[];
  label: string;
}

export type DropSource = DropSourceLaptop | DropSourcePhone | DropSourceIncoming;

export interface DropZone {
  id: string;
  rect: { x: number; y: number; width: number; height: number };
  destination: DropDestination;
}

interface DragState {
  /** A system drag is in flight (internal or external). */
  active: boolean;
  /** The drag was started by palmPC itself. */
  internal: boolean;
  sessionId: string | null;
  source: DropSource | null;
  pointer: { x: number; y: number } | null;
  zones: Record<string, DropZone>;
  hoverId: string | null;
  /** Destination resolved when an external drop ended, consumed by the async drop event. */
  pending: DropDestination | null;
  prompt: { source: DropSource; destination: DropDestination } | null;
  begin: (source: DropSource, sessionId: string) => void;
  beginExternal: () => void;
  movePointer: (x: number, y: number) => void;
  registerZone: (zone: DropZone) => void;
  unregisterZone: (id: string) => void;
  end: () => void;
  setPending: (destination: DropDestination | null) => void;
  takePending: () => DropDestination | null;
  openPrompt: (source: DropSource, destination: DropDestination) => void;
  closePrompt: () => void;
}

export function findDropZone(
  zones: Record<string, DropZone>,
  x: number,
  y: number,
): DropZone | null {
  let best: DropZone | null = null;
  let bestArea = Number.POSITIVE_INFINITY;
  for (const zone of Object.values(zones)) {
    const { rect } = zone;
    if (x < rect.x || x > rect.x + rect.width || y < rect.y || y > rect.y + rect.height) {
      continue;
    }
    const area = rect.width * rect.height;
    if (area < bestArea) {
      best = zone;
      bestArea = area;
    }
  }
  return best;
}

export const useDrag = create<DragState>((set, get) => ({
  active: false,
  internal: false,
  sessionId: null,
  source: null,
  pointer: null,
  zones: {},
  hoverId: null,
  pending: null,
  prompt: null,
  begin: (source, sessionId) =>
    set({
      active: true,
      internal: true,
      sessionId,
      source,
      pointer: null,
      hoverId: null,
      pending: null,
    }),
  beginExternal: () =>
    set({
      active: true,
      internal: false,
      sessionId: null,
      source: null,
      pointer: null,
      hoverId: null,
      pending: null,
    }),
  movePointer: (x, y) => {
    const zone = findDropZone(get().zones, x, y);
    set({ pointer: { x, y }, hoverId: zone?.id ?? null });
  },
  registerZone: zone =>
    set(state => ({ zones: { ...state.zones, [zone.id]: zone } })),
  unregisterZone: id =>
    set(state => {
      if (!state.zones[id]) {
        return state;
      }
      const zones = { ...state.zones };
      delete zones[id];
      return { zones, hoverId: state.hoverId === id ? null : state.hoverId };
    }),
  end: () =>
    set({
      active: false,
      internal: false,
      sessionId: null,
      source: null,
      pointer: null,
      hoverId: null,
    }),
  setPending: destination => set({ pending: destination }),
  takePending: () => {
    const pending = get().pending;
    if (pending) {
      set({ pending: null });
    }
    return pending;
  },
  openPrompt: (source, destination) =>
    set({ prompt: { source, destination }, active: false, internal: false, source: null }),
  closePrompt: () => set({ prompt: null }),
}));
