package app.palmpc.transfer

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Transaction
import androidx.room.Update
import kotlinx.coroutines.flow.Flow

@Dao
interface BatchDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(batch: BatchEntity)

    @Update
    suspend fun update(batch: BatchEntity)

    @Query("SELECT * FROM batches ORDER BY created_at DESC")
    fun observeAll(): Flow<List<BatchEntity>>

    @Query("SELECT * FROM batches ORDER BY created_at DESC")
    suspend fun all(): List<BatchEntity>

    @Query("SELECT * FROM batches WHERE id = :id")
    suspend fun byId(id: String): BatchEntity?

    @Query("DELETE FROM batches WHERE id = :id")
    suspend fun delete(id: String)

    @Query("DELETE FROM batches WHERE state IN ('DONE','DONE_WITH_ERRORS','FAILED','CANCELLED')")
    suspend fun clearFinished()

    @Query("UPDATE batches SET state = :state WHERE id = :id")
    suspend fun setState(id: String, state: BatchState): Int

    @Query("DELETE FROM batches")
    suspend fun clearAll()
}

@Dao
interface TransferDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertAll(items: List<TransferEntity>)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(item: TransferEntity)

    @Update
    suspend fun update(item: TransferEntity)

    @Query("SELECT * FROM transfers WHERE batch_id = :batchId ORDER BY rowid")
    suspend fun byBatch(batchId: String): List<TransferEntity>

    @Query("SELECT * FROM transfers WHERE id = :id")
    suspend fun byId(id: String): TransferEntity?

    @Query("DELETE FROM transfers WHERE batch_id = :batchId")
    suspend fun deleteBatch(batchId: String)

    @Query("DELETE FROM transfers WHERE batch_id = :batchId AND state IN ('DONE','DONE_SOURCE_KEPT','CANCELLED')")
    suspend fun deleteFinishedOf(batchId: String)

    @Query("DELETE FROM transfers WHERE state IN ('DONE','DONE_SOURCE_KEPT','CANCELLED')")
    suspend fun deleteAllFinished()

    @Query(
        "UPDATE transfers SET state = :state, updated_at = :now WHERE batch_id = :batchId " +
            "AND state IN ('QUEUED','PAUSED','WAITING_FOR_LAPTOP')",
    )
    suspend fun transitionPending(batchId: String, state: ItemState, now: Long): Int

    @Query(
        "UPDATE transfers SET state = 'CANCELLED', updated_at = :now WHERE batch_id = :batchId " +
            "AND state NOT IN ('DONE','DONE_SOURCE_KEPT','CANCELLED')",
    )
    suspend fun cancelPending(batchId: String, now: Long): Int

    @Query(
        "SELECT * FROM transfers WHERE state = 'QUEUED' " +
            "AND batch_id IN (SELECT id FROM batches WHERE state = 'RUNNING') " +
            "ORDER BY rowid LIMIT 1",
    )
    suspend fun findNextRunnable(): TransferEntity?

    @Transaction
    suspend fun leaseNext(now: Long): TransferEntity? {
        val candidate = findNextRunnable() ?: return null
        val leased = candidate.copy(state = ItemState.PREPARING, updatedAt = now)
        update(leased)
        return leased
    }

    @Query("SELECT COUNT(*) FROM transfers WHERE state IN ('QUEUED','PREPARING','RUNNING','VERIFYING','FINALIZING')")
    suspend fun countBusy(): Int

    @Query("SELECT COUNT(*) FROM transfers WHERE state = 'WAITING_FOR_LAPTOP'")
    suspend fun countWaiting(): Int

    @Query(
        "SELECT COUNT(*) FROM transfers WHERE state NOT IN " +
            "('DONE','DONE_SOURCE_KEPT','CANCELLED','NEEDS_SOURCE')",
    )
    suspend fun countUnfinished(): Int

    @Query(
        "UPDATE transfers SET state = 'QUEUED', updated_at = :now " +
            "WHERE state = 'WAITING_FOR_LAPTOP'",
    )
    suspend fun releaseWaiting(now: Long): Int

    @Query(
        "UPDATE transfers SET state = 'PAUSED', updated_at = :now " +
            "WHERE state IN ('PREPARING','RUNNING','VERIFYING','FINALIZING','QUEUED','WAITING_FOR_LAPTOP')",
    )
    suspend fun pauseAllPending(now: Long): Int

    @Query(
        "UPDATE transfers SET state = 'PAUSED', updated_at = :now " +
            "WHERE batch_id = :batchId AND state IN " +
            "('QUEUED','PREPARING','RUNNING','VERIFYING','FINALIZING','WAITING_FOR_LAPTOP')",
    )
    suspend fun pauseBatch(batchId: String, now: Long): Int

    @Query(
        "UPDATE transfers SET state = 'QUEUED', updated_at = :now " +
            "WHERE batch_id = :batchId AND state IN ('PAUSED','WAITING_FOR_LAPTOP')",
    )
    suspend fun resumeBatch(batchId: String, now: Long): Int

    @Query(
        "UPDATE transfers SET state = 'QUEUED', updated_at = :now, attempts = attempts + 1, " +
            "error_code = NULL WHERE batch_id = :batchId AND state IN ('FAILED','NEEDS_SOURCE')",
    )
    suspend fun retryFailedBatch(batchId: String, now: Long): Int
}
