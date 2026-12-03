package app.palmpc.transfer

import androidx.room.ColumnInfo
import androidx.room.Entity
import androidx.room.Index
import androidx.room.PrimaryKey
import androidx.room.TypeConverter

enum class Direction { PHONE_TO_LAPTOP, LAPTOP_TO_PHONE }

enum class BatchKind { COPY, MOVE }

enum class BatchSource { UI, DROP, SHARE }

enum class ConflictMode { RENAME, SKIP, OVERWRITE, ASK }

enum class BatchState { RUNNING, PAUSED, DONE, DONE_WITH_ERRORS, FAILED, CANCELLED }

enum class ItemState {
    QUEUED,
    PREPARING,
    RUNNING,
    VERIFYING,
    FINALIZING,
    DONE,
    FAILED,
    PAUSED,
    CANCELLED,
    NEEDS_SOURCE,
    NEEDS_DECISION,
    WAITING_FOR_LAPTOP,
    DONE_SOURCE_KEPT,
}

@Entity(
    tableName = "batches",
    indices = [Index(value = ["state"])],
)
data class BatchEntity(
    @PrimaryKey @ColumnInfo(name = "id") val id: String,
    @ColumnInfo(name = "title") val title: String,
    @ColumnInfo(name = "direction") val direction: Direction,
    @ColumnInfo(name = "kind") val kind: BatchKind,
    @ColumnInfo(name = "dest_root") val destRoot: String,
    @ColumnInfo(name = "dest_path") val destPath: String,
    @ColumnInfo(name = "conflict") val conflict: ConflictMode,
    @ColumnInfo(name = "source") val source: BatchSource,
    @ColumnInfo(name = "state") val state: BatchState,
    @ColumnInfo(name = "created_at") val createdAt: Long,
    @ColumnInfo(name = "finished_at") val finishedAt: Long? = null,
    @ColumnInfo(name = "source_deletable") val sourceDeletable: Boolean = false,
    @ColumnInfo(name = "files_done") val filesDone: Int = 0,
    @ColumnInfo(name = "files_total") val filesTotal: Int = 0,
    @ColumnInfo(name = "bytes_done") val bytesDone: Long = 0,
    @ColumnInfo(name = "bytes_total") val bytesTotal: Long = 0,
    @ColumnInfo(name = "failed_count") val failedCount: Int = 0,
    @ColumnInfo(name = "speed_bps") val speedBps: Long = 0,
    @ColumnInfo(name = "eta_sec") val etaSec: Long = -1,
)

@Entity(
    tableName = "transfers",
    indices = [
        Index(value = ["batch_id"]),
        Index(value = ["batch_id", "state"]),
    ],
)
data class TransferEntity(
    @PrimaryKey @ColumnInfo(name = "id") val id: String,
    @ColumnInfo(name = "batch_id") val batchId: String,
    @ColumnInfo(name = "src_ref") val srcRef: String,
    @ColumnInfo(name = "src_root") val srcRoot: String? = null,
    @ColumnInfo(name = "name") val name: String,
    @ColumnInfo(name = "is_dir_marker") val isDirMarker: Boolean = false,
    @ColumnInfo(name = "size") val size: Long = 0,
    @ColumnInfo(name = "mtime_ms") val mtimeMs: Long = -1,
    @ColumnInfo(name = "sha256") val sha256: String? = null,
    @ColumnInfo(name = "etag") val etag: String? = null,
    @ColumnInfo(name = "resolved") val resolved: Boolean = false,
    @ColumnInfo(name = "conflict_override") val conflictOverride: ConflictMode? = null,
    @ColumnInfo(name = "dst_root") val dstRoot: String,
    @ColumnInfo(name = "dst_path") val dstPath: String,
    @ColumnInfo(name = "state") val state: ItemState = ItemState.QUEUED,
    @ColumnInfo(name = "bytes_done") val bytesDone: Long = 0,
    @ColumnInfo(name = "upload_id") val uploadId: String? = null,
    @ColumnInfo(name = "error_code") val errorCode: String? = null,
    @ColumnInfo(name = "attempts") val attempts: Int = 0,
    @ColumnInfo(name = "updated_at") val updatedAt: Long,
)

class TransferConverters {
    @TypeConverter
    fun fromDirection(value: Direction): String = value.name

    @TypeConverter
    fun toDirection(value: String): Direction = Direction.valueOf(value)

    @TypeConverter
    fun fromBatchKind(value: BatchKind): String = value.name

    @TypeConverter
    fun toBatchKind(value: String): BatchKind = BatchKind.valueOf(value)

    @TypeConverter
    fun fromBatchSource(value: BatchSource): String = value.name

    @TypeConverter
    fun toBatchSource(value: String): BatchSource = BatchSource.valueOf(value)

    @TypeConverter
    fun fromConflictMode(value: ConflictMode): String = value.name

    @TypeConverter
    fun toConflictMode(value: String): ConflictMode = ConflictMode.valueOf(value)

    @TypeConverter
    fun fromBatchState(value: BatchState): String = value.name

    @TypeConverter
    fun toBatchState(value: String): BatchState = BatchState.valueOf(value)

    @TypeConverter
    fun fromItemState(value: ItemState): String = value.name

    @TypeConverter
    fun toItemState(value: String): ItemState = ItemState.valueOf(value)
}
