package app.palmpc.transfer

import android.util.Log
import app.palmpc.discovery.ConnectedEndpoint
import app.palmpc.net.PalmHttpException
import app.palmpc.net.PalmNet
import app.palmpc.net.PalmUploader
import app.palmpc.storage.PalmStorage
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.net.URLEncoder
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.runBlocking
import okhttp3.MediaType.Companion.toMediaType
import org.json.JSONArray
import org.json.JSONObject

/**
 * Native transfer engine: owns the queue in Room, moves bytes, and reports progress as events.
 * JavaScript never touches file bytes; it enqueues specs and mirrors the state it is told about.
 */
class TransferEngine(
    private val store: TransferStore,
    private val net: PalmNet,
    private val uploader: PalmUploader,
    private val storage: PalmStorage,
    private val endpointProvider: () -> ConnectedEndpoint?,
) {

    fun interface Listener {
        fun onEvent(type: String, payload: Map<String, Any?>)
    }

    private val listeners = ConcurrentHashMap.newKeySet<Listener>()
    private val itemThreads = Executors.newFixedThreadPool(MAX_PARALLEL) { runnable ->
        Thread(runnable, "palmpc-transfer").apply { isDaemon = true }
    }
    private val scheduler = ScheduledThreadPoolExecutor(1) { runnable ->
        Thread(runnable, "palmpc-transfer-tick").apply { isDaemon = true }
    }.apply { removeOnCancelPolicy = true }

    private val active = AtomicInteger(0)
    private val leaseLock = Any()
    private val cancelled = ConcurrentHashMap.newKeySet<String>()
    private val preparedBatches = ConcurrentHashMap.newKeySet<String>()
    private val lastProgressAt = ConcurrentHashMap<String, Long>()
    private val lastBatchEmit = ConcurrentHashMap<String, Long>()
    private val speedSamples = ConcurrentHashMap<String, SpeedSample>()
    private val ended = ConcurrentHashMap.newKeySet<String>()

    @Volatile
    private var tickFuture: ScheduledFuture<*>? = null

    private data class SpeedSample(val bytes: Long, val at: Long)

    fun addListener(listener: Listener): () -> Unit {
        listeners.add(listener)
        return { listeners.remove(listener) }
    }

    /** Called once when the engine is created: rewinds anything that was mid-flight at process death. */
    fun start() {
        runBlocking { store.restoreInterrupted(now()) }
        kick()
    }

    // ---------------------------------------------------------------- commands

    fun enqueue(specJson: String): String {
        val spec = TransferLogic.parseSpec(JSONObject(specJson))
        val batchId = TransferLogic.newId()
        val now = now()
        val title = spec.items.singleOrNull()?.name ?: "${spec.items.size} items"
        val batch = BatchEntity(
            id = batchId,
            title = title,
            direction = spec.direction,
            kind = spec.kind,
            destRoot = spec.destRoot,
            destPath = spec.destPath,
            conflict = spec.conflict,
            source = spec.source,
            state = BatchState.RUNNING,
            createdAt = now,
            sourceDeletable = spec.direction == Direction.PHONE_TO_LAPTOP &&
                spec.kind == BatchKind.COPY &&
                spec.source == BatchSource.UI,
            filesTotal = spec.items.size,
        )
        val rows = spec.items.map { item ->
            TransferEntity(
                id = TransferLogic.newId(),
                batchId = batchId,
                srcRef = item.srcRef,
                srcRoot = item.srcRoot,
                name = item.name,
                isDirMarker = item.isDir,
                size = item.size,
                mtimeMs = item.mtimeMs,
                dstRoot = spec.destRoot,
                dstPath = TransferLogic.joinPath(spec.destPath, item.name),
                state = ItemState.QUEUED,
                updatedAt = now,
            )
        }
        runBlocking {
            store.insertBatch(batch)
            store.insertItems(rows)
        }
        emitBatch(batch, force = true)
        emit("transfer/items", mapOf("batchId" to batchId, "items" to rows.map(::itemMap)))
        kick()
        return batchId
    }

    fun pause(batchId: String) {
        runBlocking {
            store.pauseBatch(batchId, now())
            store.refresh(batchId)?.let { emitBatch(it, force = true) }
        }
        kick()
    }

    fun resume(batchId: String) {
        runBlocking {
            store.resumeBatch(batchId, now())
            store.refresh(batchId)?.let { emitBatch(it, force = true) }
        }
        kick()
    }

    fun cancel(batchId: String) {
        runBlocking {
            store.items(batchId).forEach { cancelled.add(it.id) }
            store.cancelBatch(batchId, now())
            store.refresh(batchId)?.let {
                emitBatch(it, force = true)
                emitFinished(it)
            }
        }
        kick()
    }

    fun retryFailed(batchId: String) {
        runBlocking {
            store.retryFailed(batchId, now())
            ended.remove(batchId)
            store.refresh(batchId)?.let { emitBatch(it, force = true) }
        }
        kick()
    }

    fun clearFinished() {
        runBlocking { store.clearFinished() }
        emit("transfer/cleared", emptyMap())
    }

    fun resolveConflict(itemId: String, action: String, applyToBatch: Boolean) {
        val mode = when (action) {
            "rename" -> ConflictMode.RENAME
            "overwrite" -> ConflictMode.OVERWRITE
            "skip" -> ConflictMode.SKIP
            else -> throw IllegalArgumentException("unknown conflict action")
        }
        runBlocking {
            val item = store.item(itemId) ?: return@runBlocking
            if (applyToBatch) {
                store.batch(item.batchId)?.let { batch ->
                    store.updateBatch(batch.copy(conflict = mode))
                }
                store.items(item.batchId)
                    .filter { it.state == ItemState.NEEDS_DECISION }
                    .forEach { pending ->
                        store.updateItem(
                            pending.copy(
                                state = if (mode == ConflictMode.SKIP) ItemState.DONE else ItemState.QUEUED,
                                updatedAt = now(),
                            ),
                        )
                    }
            } else if (mode == ConflictMode.SKIP) {
                store.updateItem(item.copy(state = ItemState.DONE, updatedAt = now()))
            } else {
                store.updateItem(
                    item.copy(
                        state = ItemState.QUEUED,
                        conflictOverride = mode,
                        updatedAt = now(),
                    ),
                )
            }
            store.refresh(item.batchId)?.let { emitBatch(it, force = true) }
        }
        kick()
    }

    /** Deletes the phone-side sources of a verified copy batch (always an explicit user action). */
    fun deleteOriginals(batchId: String): Int {
        var deleted = 0
        runBlocking {
            val batch = store.batch(batchId) ?: return@runBlocking
            require(batch.sourceDeletable) { "batch sources are not deletable" }
            for (item in store.items(batchId)) {
                if (item.isDirMarker || item.state !in setOf(ItemState.DONE, ItemState.DONE_SOURCE_KEPT)) {
                    continue
                }
                if (runCatching { storage.delete(item.srcRef) }.isSuccess) {
                    deleted += 1
                }
            }
            store.updateBatch(batch.copy(sourceDeletable = false))
            store.refresh(batchId)?.let { emitBatch(it, force = true) }
        }
        return deleted
    }

    fun snapshot(): String = runBlocking {
        val batches = store.batches()
        val batchArray = JSONArray()
        val itemArray = JSONArray()
        batches.forEach { batch ->
            batchArray.put(JSONObject(batchMap(batch)))
            store.items(batch.id).forEach { itemArray.put(JSONObject(itemMap(it))) }
        }
        JSONObject()
            .put("batches", batchArray)
            .put("items", itemArray)
            .toString()
    }

    // ---------------------------------------------------------------- worker

    fun kick() {
        Log.d(TAG, "kick active=${active.get()} connected=${endpointProvider() != null} busy=${runBlocking { store.countBusy() }} waiting=${runBlocking { store.countWaiting() }}")
        if (endpointProvider() == null) {
            watchdog(true)
            return
        }
        synchronized(leaseLock) {
            while (active.get() < MAX_PARALLEL) {
                val item = runBlocking { store.leaseNext(now()) } ?: break
                Log.d(TAG, "leased ${item.id} ${item.name} ${item.state}")
                active.incrementAndGet()
                itemThreads.execute {
                    try {
                        process(item)
                    } catch (error: Throwable) {
                        Log.w(TAG, "transfer item ${item.id} crashed", error)
                        fail(item, "internal")
                    } finally {
                        active.decrementAndGet()
                        kick()
                    }
                }
            }
        }
        watchdog(hasWork())
    }

    private fun hasWork(): Boolean = runBlocking {
        store.countBusy() > 0 || store.countWaiting() > 0
    }

    /** True while the queue still holds anything incomplete (running, paused or waiting). */
    fun hasPending(): Boolean = runBlocking { store.countUnfinished() > 0 }

    private fun watchdog(enable: Boolean) {
        synchronized(this) {
            if (enable) {
                if (tickFuture == null || tickFuture?.isCancelled == true) {
                    tickFuture = scheduler.scheduleWithFixedDelay(
                        { runCatching { tick() } },
                        2,
                        2,
                        TimeUnit.SECONDS,
                    )
                }
            } else {
                tickFuture?.cancel(false)
                tickFuture = null
            }
        }
    }

    private fun tick() {
        if (!hasWork()) {
            watchdog(false)
            return
        }
        if (endpointProvider() == null) {
            return
        }
        runBlocking { store.releaseWaiting(now()) }
        kick()
    }

    private fun process(item: TransferEntity) {
        val batch = runBlocking { store.batch(item.batchId) } ?: return
        if (batch.state != BatchState.RUNNING) {
            updateItem(item.copy(state = ItemState.PAUSED, updatedAt = now()))
            return
        }
        val endpoint = endpointProvider()
        if (endpoint == null) {
            waiting(item)
            return
        }
        if (!preparedBatches.contains(batch.id)) {
            prepareDestination(batch, endpoint)
            preparedBatches.add(batch.id)
        }
        when {
            item.isDirMarker -> expandDir(item, batch, endpoint)
            batch.direction == Direction.PHONE_TO_LAPTOP -> uploadFile(item, batch, endpoint)
            else -> downloadFile(item, batch, endpoint)
        }
        runBlocking {
            val refreshed = store.refresh(batch.id) ?: return@runBlocking
            touchSpeed(refreshed)
            val withSpeed = store.batch(batch.id) ?: refreshed
            emitBatch(withSpeed, force = false)
            if (withSpeed.state in TERMINAL_STATES && ended.add(batch.id)) {
                emitFinished(withSpeed)
            }
        }
    }

    private fun prepareDestination(batch: BatchEntity, endpoint: ConnectedEndpoint) {
        runCatching {
            when (batch.direction) {
                Direction.PHONE_TO_LAPTOP -> mkdir(endpoint, batch.destRoot, batch.destPath)
                Direction.LAPTOP_TO_PHONE -> storage.ensureDir(batch.destPath)
            }
        }
    }

    // ---------------------------------------------------------------- folders

    private data class Child(
        val srcRef: String,
        val name: String,
        val isDir: Boolean,
        val size: Long,
        val mtimeMs: Long,
    )

    private fun expandDir(item: TransferEntity, batch: BatchEntity, endpoint: ConnectedEndpoint) {
        updateItem(item.copy(state = ItemState.RUNNING, updatedAt = now()))
        val children = when (batch.direction) {
            Direction.PHONE_TO_LAPTOP -> phoneChildren(item.srcRef)
            Direction.LAPTOP_TO_PHONE -> laptopChildren(endpoint, item.srcRoot ?: "", item.srcRef)
        }
        val now = now()
        val rows = children.map { child ->
            TransferEntity(
                id = TransferLogic.newId(),
                batchId = batch.id,
                srcRef = child.srcRef,
                srcRoot = item.srcRoot,
                name = child.name,
                isDirMarker = child.isDir,
                size = child.size,
                mtimeMs = child.mtimeMs,
                dstRoot = batch.destRoot,
                dstPath = TransferLogic.joinPath(item.dstPath, child.name),
                state = ItemState.QUEUED,
                updatedAt = now,
            )
        }
        if (rows.isNotEmpty()) {
            runBlocking { store.insertItems(rows) }
            emit("transfer/items", mapOf("batchId" to batch.id, "items" to rows.map(::itemMap)))
        }
        updateItem(item.copy(state = ItemState.DONE, bytesDone = item.size, updatedAt = now))
    }

    private fun phoneChildren(path: String): List<Child> {
        val all = mutableListOf<Child>()
        var offset = 0
        while (true) {
            val page = JSONObject(storage.list(path, offset, PHONE_PAGE))
            val entries = page.optJSONArray("entries") ?: JSONArray()
            for (index in 0 until entries.length()) {
                val entry = entries.getJSONObject(index)
                all.add(
                    Child(
                        srcRef = entry.getString("path"),
                        name = entry.getString("name"),
                        isDir = entry.optString("kind") == "dir",
                        size = entry.optLong("size", 0L),
                        mtimeMs = entry.optLong("mtime_ms", -1L),
                    ),
                )
            }
            val next = page.opt("next_offset")
            if (next == null || next == JSONObject.NULL) break
            offset = (next as Number).toInt()
        }
        return all
    }

    private fun laptopChildren(
        endpoint: ConnectedEndpoint,
        root: String,
        path: String,
    ): List<Child> {
        val all = mutableListOf<Child>()
        var cursor: String? = null
        while (true) {
            val query = StringBuilder("?path=").append(URLEncoder.encode(path, "UTF-8"))
                .append("&limit=").append(LAPTOP_PAGE)
            if (cursor != null) {
                query.append("&cursor=").append(URLEncoder.encode(cursor, "UTF-8"))
            }
            val page = JSONObject(
                net.request(
                    endpoint.host,
                    endpoint.port,
                    endpoint.pin,
                    "GET",
                    "/v1/fs/${URLEncoder.encode(root, "UTF-8")}/list$query",
                ),
            )
            val entries = page.optJSONArray("entries") ?: JSONArray()
            for (index in 0 until entries.length()) {
                val entry = entries.getJSONObject(index)
                all.add(
                    Child(
                        srcRef = entry.getString("path"),
                        name = entry.getString("name"),
                        isDir = entry.optString("kind") == "dir",
                        size = entry.optLong("size", 0L),
                        mtimeMs = entry.optLong("mtime_ms", -1L),
                    ),
                )
            }
            cursor = page.optString("next_cursor").takeIf { it.isNotEmpty() } ?: break
        }
        return all
    }

    // ---------------------------------------------------------------- upload

    private fun uploadFile(item: TransferEntity, batch: BatchEntity, endpoint: ConnectedEndpoint) {
        val dir = item.dstPath.substringBeforeLast('/', "")
        updateItem(item.copy(state = ItemState.RUNNING, updatedAt = now()))
        try {
            uploader.upload(
                host = endpoint.host,
                port = endpoint.port,
                pin = endpoint.pin,
                root = item.dstRoot,
                dir = dir,
                name = item.name,
                sourceUri = "file://${item.srcRef}",
                size = item.size,
                mtimeMs = item.mtimeMs,
                conflict = TransferLogic.serverConflict(item.conflictOverride ?: batch.conflict),
                existingUploadId = item.uploadId,
                sha256Hex = item.sha256,
                onSession = { id -> persistProgress(item.id, 0L, id, null) },
                onProgress = { done -> progress(item, done, null, null) },
                isCancelled = { cancelled.contains(item.id) || isPaused(item.batchId) },
            )
            if (batch.kind == BatchKind.MOVE) {
                val removed = runCatching { storage.delete(item.srcRef) }.isSuccess
                updateItem(
                    item.copy(
                        state = if (removed) ItemState.DONE else ItemState.DONE_SOURCE_KEPT,
                        bytesDone = item.size,
                        updatedAt = now(),
                    ),
                )
            } else {
                updateItem(
                    item.copy(state = ItemState.DONE, bytesDone = item.size, updatedAt = now()),
                )
            }
        } catch (error: Throwable) {
            if (error is PalmHttpException && error.code == "exists") {
                when (batch.conflict) {
                    ConflictMode.SKIP ->
                        updateItem(item.copy(state = ItemState.DONE, updatedAt = now()))
                    else -> conflict(item, batch)
                }
            } else {
                handleError(ensureItem(item), error)
            }
        }
    }

    // ---------------------------------------------------------------- download

    private fun downloadFile(item: TransferEntity, batch: BatchEntity, endpoint: ConnectedEndpoint) {
        val current = resolveDownloadTarget(item, batch) ?: return
        updateItem(current.copy(state = ItemState.RUNNING, updatedAt = now()))
        val part = File("${current.dstPath}.palmpart")
        val existing = if (part.exists()) part.length() else 0L
        val offset = if (existing > 0 && current.etag != null) existing else 0L
        try {
            val result = net.downloadToFile(
                host = endpoint.host,
                port = endpoint.port,
                pin = endpoint.pin,
                path = filePath(current.srcRoot ?: "", current.srcRef),
                offset = offset,
                etag = current.etag,
                partFile = part,
                onProgress = { done -> progress(current, done, null, null) },
                isCancelled = { cancelled.contains(current.id) || isPaused(current.batchId) },
            )
            val updated = current.copy(
                etag = result.etag ?: current.etag,
                size = result.totalSize.takeIf { it > 0 } ?: current.size,
                resolved = true,
                updatedAt = now(),
            )
            updateItem(updated)
            if (result.complete) {
                finalizeDownload(updated, part, batch)
            } else {
                verifyDownload(updated, part, batch, endpoint)
            }
        } catch (error: Throwable) {
            if (part.exists() && error !is TransferPaused && !isConnectionError(error)) {
                part.delete()
            }
            handleError(current, error)
        }
    }

    private fun resolveDownloadTarget(item: TransferEntity, batch: BatchEntity): TransferEntity? {
        if (item.resolved) {
            return item
        }
        val desired = File(item.dstPath)
        val mode = item.conflictOverride ?: batch.conflict
        if (desired.exists()) {
            when (mode) {
                ConflictMode.SKIP -> {
                    updateItem(item.copy(state = ItemState.DONE, resolved = true, updatedAt = now()))
                    return null
                }
                ConflictMode.ASK -> {
                    conflict(item, batch)
                    return null
                }
                ConflictMode.OVERWRITE -> Unit
                ConflictMode.RENAME -> {
                    val target = storage.prepareNewFile(item.dstPath)
                    return item.copy(dstPath = target.absolutePath, resolved = true, updatedAt = now())
                }
            }
        }
        return item.copy(resolved = true, updatedAt = now())
    }

    private fun verifyDownload(
        item: TransferEntity,
        part: File,
        batch: BatchEntity,
        endpoint: ConnectedEndpoint,
    ) {
        if (item.size > 0 && part.length() != item.size) {
            part.delete()
            fail(item, "size_mismatch")
            return
        }
        updateItem(item.copy(state = ItemState.VERIFYING, updatedAt = now()))
        val localHash = sha256Of(part)
        val remote = JSONObject(
            net.request(
                endpoint.host,
                endpoint.port,
                endpoint.pin,
                "GET",
                "/v1/fs/${URLEncoder.encode(item.srcRoot ?: "", "UTF-8")}/hash" +
                    "?path=${URLEncoder.encode(item.srcRef, "UTF-8")}",
            ),
        )
        val expected = remote.optString("sha256")
        if (expected.isNotEmpty() && expected != localHash) {
            part.delete()
            fail(item, "checksum_mismatch")
            return
        }
        finalizeDownload(item.copy(sha256 = localHash), part, batch)
    }

    private fun finalizeDownload(item: TransferEntity, part: File, batch: BatchEntity) {
        updateItem(item.copy(state = ItemState.FINALIZING, updatedAt = now()))
        val target = File(item.dstPath)
        if (target.exists()) {
            target.delete()
        }
        target.parentFile?.let { parent -> if (!parent.exists()) parent.mkdirs() }
        if (!part.renameTo(target)) {
            part.copyTo(target, overwrite = true)
            part.delete()
        }
        if (batch.kind == BatchKind.MOVE) {
            deleteLaptopSource(item, batch)
        }
        updateItem(
            item.copy(
                state = ItemState.DONE,
                bytesDone = target.length(),
                size = target.length(),
                resolved = true,
                updatedAt = now(),
            ),
        )
    }

    private fun deleteLaptopSource(item: TransferEntity, batch: BatchEntity) {
        val endpoint = endpointProvider() ?: return
        val jobId = runCatching {
            val expect = JSONObject().put("size", item.size)
            if (item.mtimeMs >= 0) expect.put("mtime_ms", item.mtimeMs)
            val body = JSONObject()
                .put("op", "delete")
                .put("root", item.srcRoot ?: batch.destRoot)
                .put(
                    "items",
                    JSONArray().put(JSONObject().put("path", item.srcRef).put("expect", expect)),
                )
                .toString()
            JSONObject(
                net.request(endpoint.host, endpoint.port, endpoint.pin, "POST", "/v1/jobs", body),
            ).optString("job_id")
        }.getOrNull().orEmpty()
        if (jobId.isEmpty()) {
            updateItem(item.copy(state = ItemState.DONE_SOURCE_KEPT, updatedAt = now()))
            return
        }
        repeat(20) {
            val state = runCatching {
                JSONObject(
                    net.request(
                        endpoint.host,
                        endpoint.port,
                        endpoint.pin,
                        "GET",
                        "/v1/jobs/$jobId",
                    ),
                ).optString("state")
            }.getOrNull().orEmpty()
            when (state) {
                "done" -> return
                "failed", "cancelled" -> {
                    updateItem(item.copy(state = ItemState.DONE_SOURCE_KEPT, updatedAt = now()))
                    return
                }
            }
            Thread.sleep(250)
        }
        updateItem(item.copy(state = ItemState.DONE_SOURCE_KEPT, updatedAt = now()))
    }

    // ---------------------------------------------------------------- errors

    private fun handleError(item: TransferEntity, error: Throwable) {
        Log.w(TAG, "item ${item.id} (${item.name}) failed: ${error.javaClass.simpleName}: ${error.message}", error)
        when {
            error is TransferPaused || cancelled.contains(item.id) ->
                updateItem(item.copy(state = ItemState.PAUSED, updatedAt = now()))
            error is FileNotFoundException ->
                updateItem(item.copy(state = ItemState.NEEDS_SOURCE, errorCode = "source_missing", updatedAt = now()))
            isConnectionError(error) -> waiting(item)
            else -> fail(item, errorCode(error))
        }
    }

    private fun conflict(item: TransferEntity, batch: BatchEntity) {
        updateItem(item.copy(state = ItemState.NEEDS_DECISION, updatedAt = now()))
        emit(
            "transfer/conflict",
            mapOf("itemId" to item.id, "batchId" to batch.id, "name" to item.name),
        )
    }

    private fun waiting(item: TransferEntity) {
        val current = ensureItem(item)
        if (current.state == ItemState.WAITING_FOR_LAPTOP) {
            return
        }
        updateItem(current.copy(state = ItemState.WAITING_FOR_LAPTOP, updatedAt = now()))
        emit(
            "transfer/attention",
            mapOf("batchId" to current.batchId, "itemId" to current.id, "reason" to "waiting_for_laptop"),
        )
    }

    private fun fail(item: TransferEntity, code: String) {
        val current = ensureItem(item)
        updateItem(current.copy(state = ItemState.FAILED, errorCode = code, updatedAt = now()))
    }

    // ---------------------------------------------------------------- helpers

    private fun ensureItem(item: TransferEntity): TransferEntity =
        runBlocking { store.item(item.id) } ?: item

    private fun updateItem(item: TransferEntity) {
        runBlocking { store.updateItem(item) }
        emitItem(item)
        val batch = runBlocking { store.batch(item.batchId) } ?: return
        runBlocking { store.refresh(batch.id) }?.let { refreshed ->
            touchSpeed(refreshed)
            runBlocking { store.batch(refreshed.id) }?.let { emitBatch(it, force = false) }
        }
    }

    private fun progress(
        item: TransferEntity,
        bytesDone: Long,
        sessionId: String?,
        sha: String?,
    ) {
        val at = now()
        val last = lastProgressAt[item.id] ?: 0L
        if (at - last < PROGRESS_INTERVAL_MS) {
            return
        }
        lastProgressAt[item.id] = at
        persistProgress(item.id, bytesDone, sessionId, sha)
        val fresh = runBlocking { store.item(item.id) } ?: item
        emitItem(fresh)
        runBlocking { store.refresh(item.batchId) }?.let { refreshed ->
            touchSpeed(refreshed)
            runBlocking { store.batch(refreshed.id) }?.let { emitBatch(it, force = false) }
        }
    }

    private fun persistProgress(
        itemId: String,
        bytesDone: Long,
        sessionId: String?,
        sha: String?,
    ) {
        runBlocking {
            val current = store.item(itemId) ?: return@runBlocking
            store.updateItem(
                current.copy(
                    bytesDone = bytesDone,
                    uploadId = sessionId ?: current.uploadId,
                    sha256 = sha ?: current.sha256,
                    updatedAt = now(),
                ),
            )
        }
    }

    /** EWMA throughput + ETA for the batch, sampled on every progress tick. */
    private fun touchSpeed(batch: BatchEntity) {
        val items = runBlocking { store.items(batch.id) }
        var bytes = 0L
        for (item in items) {
            if (!item.isDirMarker) bytes += item.bytesDone.coerceAtLeast(0L)
        }
        val at = now()
        val previous = speedSamples[batch.id]
        val speed = if (previous == null) {
            batch.speedBps.coerceAtLeast(0L)
        } else {
            TransferLogic.nextSpeed(batch.speedBps, previous.bytes, previous.at, bytes, at)
        }
        speedSamples[batch.id] = SpeedSample(bytes, at)
        if (speed != batch.speedBps || previous == null) {
            runBlocking {
                store.updateBatch(
                    batch.copy(
                        speedBps = speed,
                        etaSec = TransferLogic.etaSec(speed, bytes, batch.bytesTotal),
                    ),
                )
            }
        }
    }

    private fun isPaused(batchId: String): Boolean =
        runBlocking { store.batch(batchId)?.state == BatchState.PAUSED }

    private fun mkdir(endpoint: ConnectedEndpoint, root: String, path: String) {
        if (path.isEmpty()) return
        net.request(
            endpoint.host,
            endpoint.port,
            endpoint.pin,
            "POST",
            "/v1/fs/${URLEncoder.encode(root, "UTF-8")}/mkdir",
            JSONObject().put("path", path).toString(),
        )
    }

    private fun filePath(root: String, path: String): String =
        "/v1/fs/${URLEncoder.encode(root, "UTF-8")}/file?path=${URLEncoder.encode(path, "UTF-8")}"

    private fun sha256Of(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }

    private fun isConnectionError(error: Throwable): Boolean =
        error is IOException && error !is TransferPaused

    private fun errorCode(error: Throwable): String = when (error) {
        is PalmHttpException -> error.code
        is SecurityException -> "no_permission"
        is IllegalArgumentException -> "invalid_request"
        else -> "internal"
    }

    private fun now(): Long = System.currentTimeMillis()

    // ---------------------------------------------------------------- events

    private fun emit(type: String, payload: Map<String, Any?>) {
        listeners.forEach { runCatching { it.onEvent(type, payload) } }
    }

    private fun emitItem(item: TransferEntity) {
        emit("transfer/item", itemMap(item))
    }

    private fun emitBatch(batch: BatchEntity, force: Boolean) {
        val at = now()
        val last = lastBatchEmit[batch.id] ?: 0L
        if (!force && at - last < BATCH_EMIT_INTERVAL_MS) {
            return
        }
        lastBatchEmit[batch.id] = at
        emit("transfer/batch", batchMap(batch))
    }

    private fun emitFinished(batch: BatchEntity) {
        emit("transfer/finished", batchMap(batch))
    }

    private fun itemMap(item: TransferEntity): Map<String, Any?> = linkedMapOf(
        "id" to item.id,
        "batchId" to item.batchId,
        "name" to item.name,
        "state" to item.state.name.lowercase(),
        "bytesDone" to item.bytesDone,
        "size" to item.size,
        "errorCode" to item.errorCode,
        "isDir" to item.isDirMarker,
        "srcRoot" to item.srcRoot,
        "srcPath" to item.srcRef,
        "dstRoot" to item.dstRoot,
        "dstPath" to item.dstPath,
        "mtimeMs" to item.mtimeMs,
        "attempts" to item.attempts,
    )

    private fun batchMap(batch: BatchEntity): Map<String, Any?> = linkedMapOf(
        "batchId" to batch.id,
        "title" to batch.title,
        "direction" to if (batch.direction == Direction.PHONE_TO_LAPTOP) {
            "phone_to_laptop"
        } else {
            "laptop_to_phone"
        },
        "kind" to batch.kind.name.lowercase(),
        "state" to batch.state.name.lowercase(),
        "filesDone" to batch.filesDone,
        "filesTotal" to batch.filesTotal,
        "bytesDone" to batch.bytesDone,
        "bytesTotal" to batch.bytesTotal,
        "speedBps" to batch.speedBps,
        "etaSec" to batch.etaSec,
        "failedCount" to batch.failedCount,
        "sourceDeletable" to batch.sourceDeletable,
        "destPath" to batch.destPath,
        "destRoot" to batch.destRoot,
        "conflict" to batch.conflict.name.lowercase(),
        "source" to batch.source.name.lowercase(),
        "createdAt" to batch.createdAt,
        "finishedAt" to batch.finishedAt,
    )

    private companion object {
        const val TAG = "palmPC.transfer"
        const val MAX_PARALLEL = 2
        const val PHONE_PAGE = 200
        const val LAPTOP_PAGE = 500
        const val PROGRESS_INTERVAL_MS = 300L
        const val BATCH_EMIT_INTERVAL_MS = 200L
        val TERMINAL_STATES = setOf(
            BatchState.DONE,
            BatchState.DONE_WITH_ERRORS,
            BatchState.FAILED,
            BatchState.CANCELLED,
        )
        val JSON = "application/json".toMediaType()
    }
}
