import { create } from 'zustand';
import { native } from '../native';
import type { IncomingBatch } from '../native/types';

/** A finished transfer's link back to the drop batch that fed it. */
export interface PendingIncoming {
  handleId: string;
  /** Move was chosen: delete the originals in the source app once the copy lands. */
  deleteOriginals: boolean;
}

interface IncomingState {
  batches: IncomingBatch[];
  /** batchId → incoming batch whose cache files must survive until the transfer finishes. */
  pendingDiscard: Record<string, PendingIncoming>;
  add: (batch: IncomingBatch) => void;
  remove: (handleId: string) => void;
  clear: () => void;
  linkBatch: (batchId: string, handleId: string, deleteOriginals?: boolean) => void;
  releaseBatch: (batchId: string) => void;
}

export const useIncoming = create<IncomingState>(set => ({
  batches: [],
  pendingDiscard: {},
  add: batch =>
    set(state =>
      state.batches.some(item => item.handleId === batch.handleId)
        ? state
        : { batches: [...state.batches, batch] },
    ),
  remove: handleId =>
    set(state => ({
      batches: state.batches.filter(item => item.handleId !== handleId),
    })),
  clear: () => set({ batches: [], pendingDiscard: {} }),
  linkBatch: (batchId, handleId, deleteOriginals = false) =>
    set(state => ({
      pendingDiscard: { ...state.pendingDiscard, [batchId]: { handleId, deleteOriginals } },
    })),
  releaseBatch: batchId =>
    set(state => {
      const pending = state.pendingDiscard[batchId];
      if (!pending) {
        return state;
      }
      if (pending.deleteOriginals) {
        native.sourcesFinish(pending.handleId, true).catch(() => {
          native.sourcesDiscard(pending.handleId).catch(() => undefined);
        });
      } else {
        native.sourcesDiscard(pending.handleId).catch(() => undefined);
      }
      const pendingDiscard = { ...state.pendingDiscard };
      delete pendingDiscard[batchId];
      return {
        pendingDiscard,
        batches: state.batches.filter(item => item.handleId !== pending.handleId),
      };
    }),
}));
