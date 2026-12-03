import { create } from 'zustand';
import { native } from '../native';
import type {
  TransferBatch,
  TransferBatchState,
  TransferItem,
  TransferSnapshot,
} from '../native/types';

const TERMINAL = new Set<TransferBatchState>([
  'done',
  'done_with_errors',
  'failed',
  'cancelled',
]);

interface TransferConflictPrompt {
  itemId: string;
  batchId: string;
  name: string;
}

interface TransfersState {
  batches: TransferBatch[];
  items: TransferItem[];
  conflicts: TransferConflictPrompt[];
  hydrated: boolean;
  hydrate: (snapshot: TransferSnapshot) => void;
  upsertBatch: (batch: TransferBatch) => void;
  upsertItem: (item: TransferItem) => void;
  setItems: (batchId: string, items: TransferItem[]) => void;
  cleared: () => void;
  removeBatch: (batchId: string) => void;
  addConflict: (conflict: TransferConflictPrompt) => void;
  dismissConflicts: (batchId: string) => void;
}

function sortBatches(batches: TransferBatch[]): TransferBatch[] {
  return [...batches].sort((a, b) => b.createdAt - a.createdAt);
}

export const useTransfers = create<TransfersState>(set => ({
  batches: [],
  items: [],
  conflicts: [],
  hydrated: false,
  hydrate: snapshot =>
    set({
      batches: sortBatches(snapshot.batches),
      items: snapshot.items,
      hydrated: true,
    }),
  upsertBatch: batch =>
    set(current => {
      const index = current.batches.findIndex(entry => entry.batchId === batch.batchId);
      const batches = [...current.batches];
      if (index < 0) {
        batches.push(batch);
      } else {
        batches[index] = batch;
      }
      return { batches: sortBatches(batches) };
    }),
  upsertItem: item =>
    set(current => {
      const index = current.items.findIndex(entry => entry.id === item.id);
      const items = [...current.items];
      if (index < 0) {
        items.push(item);
      } else {
        items[index] = item;
      }
      return { items };
    }),
  setItems: (batchId, items) =>
    set(current => ({
      items: [...current.items.filter(item => item.batchId !== batchId), ...items],
    })),
  cleared: () =>
    set(current => ({
      batches: current.batches.filter(batch => !TERMINAL.has(batch.state)),
      items: current.items.filter(item => {
        const batch = current.batches.find(entry => entry.batchId === item.batchId);
        return batch ? !TERMINAL.has(batch.state) : false;
      }),
    })),
  removeBatch: batchId =>
    set(current => ({
      batches: current.batches.filter(batch => batch.batchId !== batchId),
      items: current.items.filter(item => item.batchId !== batchId),
      conflicts: current.conflicts.filter(conflict => conflict.batchId !== batchId),
    })),
  addConflict: conflict =>
    set(current => ({
      conflicts: current.conflicts.some(entry => entry.itemId === conflict.itemId)
        ? current.conflicts
        : [...current.conflicts, conflict],
    })),
  dismissConflicts: key =>
    set(current => ({
      conflicts:
        key === '*'
          ? []
          : current.conflicts.filter(
              conflict => conflict.batchId !== key && conflict.itemId !== key,
            ),
    })),
}));

/** Pulls the authoritative queue from Kotlin once on startup and after resume. */
export async function hydrateTransfers(): Promise<void> {
  try {
    const snapshot = await native.transfersSnapshot();
    useTransfers.getState().hydrate(snapshot);
  } catch {
    // Native layer not ready yet; events will fill the mirror as soon as work starts.
  }
}

export function isBatchActive(batch: TransferBatch): boolean {
  return batch.state === 'running' || batch.state === 'paused';
}

export function batchItems(batchId: string): (state: TransfersState) => TransferItem[] {
  return state => state.items.filter(item => item.batchId === batchId);
}
