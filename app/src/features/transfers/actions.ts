import { native } from '../../native';
import type { TransferBatch, TransferItem } from '../../native/types';
import { useTransfers } from '../../state/transfers';

export async function resolveConflict(
  itemId: string,
  action: 'rename' | 'overwrite' | 'skip',
  applyToBatch: boolean,
): Promise<void> {
  const conflict = useTransfers.getState().conflicts.find(entry => entry.itemId === itemId);
  await native.transfersResolveConflict(itemId, action, applyToBatch);
  if (conflict) {
    useTransfers.getState().dismissConflicts(applyToBatch ? conflict.batchId : itemId);
  }
}

export async function pauseBatch(batchId: string): Promise<void> {
  await native.transfersPause(batchId);
}

export async function resumeBatch(batchId: string): Promise<void> {
  await native.transfersResume(batchId);
}

export async function cancelBatch(batchId: string): Promise<void> {
  await native.transfersCancel(batchId);
}

export async function retryBatch(batchId: string): Promise<void> {
  await native.transfersRetryFailed(batchId);
}

export async function clearFinishedBatches(): Promise<void> {
  await native.transfersClearFinished();
  useTransfers.getState().cleared();
}

export async function deleteBatchOriginals(batchId: string): Promise<number> {
  return native.transfersDeleteOriginals(batchId);
}

export function batchDetailLine(batch: TransferBatch): string {
  const direction = batch.direction === 'phone_to_laptop' ? 'to laptop' : 'to phone';
  return `${batch.kind} ${direction}`;
}

export function itemPercent(item: TransferItem): number {
  if (item.size <= 0) {
    return item.state === 'done' || item.state === 'done_source_kept' ? 100 : 0;
  }
  return Math.min(100, Math.round((item.bytesDone / item.size) * 100));
}
