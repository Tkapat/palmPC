package app.palmpc.transfer

import java.util.UUID
import org.json.JSONObject

data class SpecItem(
    val srcRef: String,
    val srcRoot: String?,
    val name: String,
    val isDir: Boolean,
    val size: Long,
    val mtimeMs: Long,
)

/** Kotlin side of the `BatchSpec` the JS layer hands to `transfers.enqueue`. */
data class BatchSpec(
    val kind: BatchKind,
    val direction: Direction,
    val items: List<SpecItem>,
    val destRoot: String,
    val destPath: String,
    val conflict: ConflictMode,
    val source: BatchSource,
    val sourceHandle: String?,
)

data class BatchCounters(
    val filesDone: Int,
    val filesTotal: Int,
    val bytesDone: Long,
    val bytesTotal: Long,
    val failedCount: Int,
)

/**
 * Pure transfer rules: spec parsing, batch-state derivation, counters and speed/ETA. Nothing here
 * touches Android or the network, so the JVM test suite can pin the behaviour down.
 */
object TransferLogic {
    const val EWMA_ALPHA = 0.2

    private val ACTIVE = setOf(
        ItemState.QUEUED,
        ItemState.PREPARING,
        ItemState.RUNNING,
        ItemState.VERIFYING,
        ItemState.FINALIZING,
        ItemState.WAITING_FOR_LAPTOP,
        ItemState.NEEDS_DECISION,
    )

    private val SUCCEEDED = setOf(ItemState.DONE, ItemState.DONE_SOURCE_KEPT)

    fun newId(): String = UUID.randomUUID().toString()

    fun joinPath(base: String, name: String): String {
        val trimmed = base.trimEnd('/')
        return if (trimmed.isEmpty()) name else "$trimmed/$name"
    }

    fun parseSpec(json: JSONObject): BatchSpec {
        val kind = BatchKind.valueOf(json.getString("kind").uppercase())
        val direction = when (json.getString("direction")) {
            "phone_to_laptop" -> Direction.PHONE_TO_LAPTOP
            "laptop_to_phone" -> Direction.LAPTOP_TO_PHONE
            else -> throw IllegalArgumentException("unknown direction")
        }
        val rawItems = json.getJSONArray("items")
        require(rawItems.length() > 0) { "batch needs at least one item" }
        val items = buildList {
            for (index in 0 until rawItems.length()) {
                val raw = rawItems.getJSONObject(index)
                val path = raw.optString("path").ifEmpty { raw.optString("uri") }
                    .removePrefix("file://")
                require(path.isNotEmpty()) { "item $index has no source path" }
                add(
                    SpecItem(
                        srcRef = path,
                        srcRoot = raw.optString("root").takeIf { it.isNotEmpty() },
                        name = raw.getString("name"),
                        isDir = raw.optBoolean("isDir", false),
                        size = raw.optLong("size", 0L),
                        mtimeMs = raw.optLong("mtime_ms", -1L),
                    ),
                )
            }
        }
        if (direction == Direction.LAPTOP_TO_PHONE) {
            require(items.all { !it.srcRoot.isNullOrEmpty() }) { "laptop items need a source root" }
        }
        val dest = json.getJSONObject("dest")
        val destPath = dest.optString("path").trimEnd('/')
        val createFolder = dest.optString("createFolder")
        val conflict = when (json.optString("conflict", "rename")) {
            "rename" -> ConflictMode.RENAME
            "skip" -> ConflictMode.SKIP
            "overwrite" -> ConflictMode.OVERWRITE
            "ask" -> ConflictMode.ASK
            else -> throw IllegalArgumentException("unknown conflict policy")
        }
        val source = when (json.optString("source", "ui")) {
            "ui" -> BatchSource.UI
            "drop" -> BatchSource.DROP
            "share" -> BatchSource.SHARE
            else -> BatchSource.UI
        }
        return BatchSpec(
            kind = kind,
            direction = direction,
            items = items,
            destRoot = dest.optString("root"),
            destPath = if (createFolder.isEmpty()) destPath else joinPath(destPath, createFolder),
            conflict = conflict,
            source = source,
            sourceHandle = json.optString("sourceHandle").takeIf { it.isNotEmpty() },
        )
    }

    /** The server only understands reject/rename/overwrite; skip and ask are resolved here. */
    fun serverConflict(mode: ConflictMode): String = when (mode) {
        ConflictMode.RENAME -> "rename"
        ConflictMode.OVERWRITE -> "overwrite"
        ConflictMode.SKIP, ConflictMode.ASK -> "reject"
    }

    fun deriveBatchState(states: List<ItemState>): BatchState {
        if (states.isEmpty()) {
            return BatchState.CANCELLED
        }
        if (states.any { it in ACTIVE }) {
            return BatchState.RUNNING
        }
        if (states.any { it == ItemState.PAUSED }) {
            return BatchState.PAUSED
        }
        if (states.all { it in SUCCEEDED }) {
            return BatchState.DONE
        }
        if (states.any { it == ItemState.CANCELLED }) {
            return BatchState.CANCELLED
        }
        if (states.any { it == ItemState.FAILED || it == ItemState.NEEDS_SOURCE }) {
            return if (states.any { it in SUCCEEDED }) {
                BatchState.DONE_WITH_ERRORS
            } else {
                BatchState.FAILED
            }
        }
        return BatchState.DONE
    }

    fun counters(items: List<TransferEntity>): BatchCounters {
        var filesDone = 0
        var bytesDone = 0L
        var bytesTotal = 0L
        var failed = 0
        for (item in items) {
            if (!item.isDirMarker) {
                bytesTotal += item.size.coerceAtLeast(0L)
                bytesDone += item.bytesDone.coerceAtLeast(0L).coerceAtMost(item.size.coerceAtLeast(0L))
            }
            when (item.state) {
                ItemState.DONE, ItemState.DONE_SOURCE_KEPT -> filesDone += 1
                ItemState.FAILED, ItemState.NEEDS_SOURCE -> failed += 1
                else -> Unit
            }
        }
        return BatchCounters(
            filesDone = filesDone,
            filesTotal = items.size,
            bytesDone = bytesDone,
            bytesTotal = bytesTotal,
            failedCount = failed,
        )
    }

    /** EWMA of throughput (alpha 0.2) so a single slow chunk cannot swing the ETA. */
    fun nextSpeed(
        previousBps: Long,
        previousBytes: Long,
        previousAtMs: Long,
        bytesDone: Long,
        nowMs: Long,
        alpha: Double = EWMA_ALPHA,
    ): Long {
        if (previousAtMs <= 0 || nowMs <= previousAtMs) {
            return previousBps.coerceAtLeast(0L)
        }
        val deltaBytes = bytesDone - previousBytes
        if (deltaBytes < 0) {
            return previousBps.coerceAtLeast(0L)
        }
        val elapsedMs = nowMs - previousAtMs
        val instantaneous = deltaBytes * 1000.0 / elapsedMs
        return if (previousBps <= 0) {
            instantaneous.toLong()
        } else {
            (alpha * instantaneous + (1 - alpha) * previousBps).toLong()
        }
    }

    fun etaSec(speedBps: Long, bytesDone: Long, bytesTotal: Long): Long {
        if (speedBps <= 0 || bytesTotal <= bytesDone) {
            return -1L
        }
        return (bytesTotal - bytesDone) / speedBps
    }
}
