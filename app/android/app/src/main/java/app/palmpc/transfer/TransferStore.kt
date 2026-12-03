package app.palmpc.transfer

/**
 * Thin, transaction-aware facade over the Room DAOs. The engine talks to this instead of the DAOs
 * so batch/item invariants (state transitions, counters) live in one place.
 */
class TransferStore(private val db: TransferDatabase) {

    private val batches = db.batches()
    private val transfers = db.transfers()

    suspend fun insertBatch(batch: BatchEntity) = batches.upsert(batch)

    suspend fun insertItems(items: List<TransferEntity>) = transfers.upsertAll(items)

    suspend fun updateItem(item: TransferEntity) = transfers.update(item)

    suspend fun updateBatch(batch: BatchEntity) = batches.update(batch)

    suspend fun batch(id: String): BatchEntity? = batches.byId(id)

    suspend fun batches(): List<BatchEntity> = batches.all()

    suspend fun items(batchId: String): List<TransferEntity> = transfers.byBatch(batchId)

    suspend fun item(id: String): TransferEntity? = transfers.byId(id)

    suspend fun leaseNext(now: Long): TransferEntity? = transfers.leaseNext(now)

    suspend fun releaseWaiting(now: Long): Int = transfers.releaseWaiting(now)

    suspend fun countBusy(): Int = transfers.countBusy()

    suspend fun countWaiting(): Int = transfers.countWaiting()

    suspend fun countUnfinished(): Int = transfers.countUnfinished()

    suspend fun pauseAllPending(now: Long): Int = transfers.pauseAllPending(now)

    suspend fun pauseBatch(batchId: String, now: Long): Int {
        val changed = transfers.pauseBatch(batchId, now)
        batches.setState(batchId, BatchState.PAUSED)
        return changed
    }

    suspend fun resumeBatch(batchId: String, now: Long): Int {
        val changed = transfers.resumeBatch(batchId, now)
        batches.setState(batchId, BatchState.RUNNING)
        return changed
    }

    suspend fun cancelBatch(batchId: String, now: Long): Int {
        val changed = transfers.cancelPending(batchId, now)
        batches.setState(batchId, BatchState.CANCELLED)
        return changed
    }

    suspend fun retryFailed(batchId: String, now: Long): Int {
        val changed = transfers.retryFailedBatch(batchId, now)
        batches.setState(batchId, BatchState.RUNNING)
        return changed
    }

    suspend fun clearFinished() {
        transfers.deleteAllFinished()
        batches.clearFinished()
    }

    /** After process death: anything mid-flight becomes paused so the user can resume on purpose. */
    suspend fun restoreInterrupted(now: Long) {
        for (batch in batches.all()) {
            val items = transfers.byBatch(batch.id)
            val needsPause = items.any {
                it.state in setOf(
                    ItemState.PREPARING,
                    ItemState.RUNNING,
                    ItemState.VERIFYING,
                    ItemState.FINALIZING,
                )
            }
            if (needsPause) {
                transfers.pauseBatch(batch.id, now)
                batches.setState(batch.id, BatchState.PAUSED)
            }
        }
    }

    /** Recomputes the derived batch state/counters from its items and persists the result. */
    suspend fun refresh(batchId: String): BatchEntity? {
        val batch = batches.byId(batchId) ?: return null
        val items = transfers.byBatch(batchId)
        val derived = TransferLogic.deriveBatchState(items.map { it.state })
        val counters = TransferLogic.counters(items)
        val terminal = derived != BatchState.RUNNING && derived != BatchState.PAUSED
        val updated = batch.copy(
            state = derived,
            filesDone = counters.filesDone,
            filesTotal = counters.filesTotal,
            bytesDone = counters.bytesDone,
            bytesTotal = counters.bytesTotal,
            failedCount = counters.failedCount,
            finishedAt = if (terminal) (batch.finishedAt ?: System.currentTimeMillis()) else null,
        )
        batches.update(updated)
        return updated
    }
}
