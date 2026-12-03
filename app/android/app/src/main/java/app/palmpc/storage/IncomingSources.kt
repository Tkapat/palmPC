package app.palmpc.storage

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.view.DragAndDropPermissions
import android.provider.OpenableColumns
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.WritableMap
import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject

private data class IncomingItem(
    val handle: String,
    val name: String,
    val size: Long,
    val mime: String,
    val file: File,
)

private data class IncomingBatch(
    val id: String,
    val source: String,
    val dir: File,
    val items: List<IncomingItem>,
    val createdAt: Long,
    val x: Float = 0f,
    val y: Float = 0f,
    val originals: List<Uri> = emptyList(),
    val permissions: DragAndDropPermissions? = null,
)

/**
 * Share-sheet and external-drag intake.
 *
 * Content URIs are only valid while the granting activity lives, so every item is streamed into
 * app cache immediately. Only names, sizes, mimes and a self-owned content:// URI cross the
 * bridge; bytes never do. Batches stay available until JS discards them or they expire.
 */
object IncomingSources {

    private const val CACHE_DIR = "incoming"
    private const val MAX_AGE_MS = 24L * 60L * 60L * 1000L

    private val io = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "palmpc-incoming").apply { isDaemon = true }
    }

    private val batches = ConcurrentHashMap<String, IncomingBatch>()
    private val dirs = ConcurrentHashMap<String, File>()

    @Volatile
    private var listener: ((WritableMap) -> Unit)? = null

    fun setListener(callback: ((WritableMap) -> Unit)?) {
        listener = callback
        if (callback != null) {
            batches.values.sortedBy { it.createdAt }.forEach { emit(callback, it) }
        }
    }

    fun pending(): String {
        val array = JSONArray()
        batches.values.sortedBy { it.createdAt }.forEach { batch ->
            array.put(describe(batch))
        }
        return JSONObject().put("batches", array).toString()
    }

    fun discard(context: Context, handleId: String) {
        val batch = batches.remove(handleId) ?: return
        dirs.remove(handleId)
        batch.permissions?.release()
        runCatching { batch.dir.deleteRecursively() }
    }

    /**
     * Ends a batch after JS has copied/moved it. With `deleteOriginals`, each source URI is
     * deleted through the still-held drag permission; the platform may refuse for read-only
     * grants, so the result reports how many originals were removed and how many were kept.
     */
    fun finish(context: Context, handleId: String, deleteOriginals: Boolean): String {
        val batch = batches.remove(handleId)
            ?: return JSONObject().put("deleted", 0).put("kept", 0).put("failed", 0).toString()
        dirs.remove(handleId)
        var deleted = 0
        var kept = 0
        var failed = 0
        if (deleteOriginals) {
            batch.originals.forEach { uri ->
                val removed = runCatching {
                    context.contentResolver.delete(uri, null, null)
                }.getOrDefault(0)
                if (removed > 0) {
                    deleted += 1
                } else {
                    kept += 1
                }
            }
        }
        batch.permissions?.release()
        if (!runCatching { batch.dir.deleteRecursively() }.getOrDefault(false)) {
            failed += 1
        }
        return JSONObject()
            .put("deleted", deleted)
            .put("kept", kept)
            .put("failed", failed)
            .toString()
    }

    /**
     * Copies every readable URI into a fresh cache directory, then emits `share/received` or
     * `drop/dropped`. Unreadable URIs are skipped; an empty result is silently dropped.
     */
    fun receive(
        context: Context,
        uris: List<Uri>,
        source: String,
        x: Float = 0f,
        y: Float = 0f,
        permissions: DragAndDropPermissions? = null,
        onFinished: (() -> Unit)? = null,
    ) {
        if (uris.isEmpty()) {
            permissions?.release()
            onFinished?.invoke()
            return
        }
        val appContext = context.applicationContext
        io.execute {
            try {
                val id = UUID.randomUUID().toString()
                val dir = File(appContext.cacheDir, "$CACHE_DIR/$id").apply { mkdirs() }
                val items = mutableListOf<IncomingItem>()
                uris.forEachIndexed { index, uri ->
                    val item = runCatching { copy(appContext, dir, index, uri) }.getOrNull()
                    if (item != null) {
                        items += item
                    }
                }
                if (items.isEmpty()) {
                    dir.deleteRecursively()
                    permissions?.release()
                    return@execute
                }
                val batch = IncomingBatch(
                    id = id,
                    source = source,
                    dir = dir,
                    items = items,
                    createdAt = System.currentTimeMillis(),
                    x = x / appContext.resources.displayMetrics.density,
                    y = y / appContext.resources.displayMetrics.density,
                    originals = uris,
                    permissions = permissions,
                )
                batches[id] = batch
                dirs[id] = dir
                prune(appContext)
                listener?.let { emit(it, batch) }
            } finally {
                onFinished?.invoke()
            }
        }
    }

    private fun copy(context: Context, dir: File, index: Int, uri: Uri): IncomingItem {
        val resolver = context.contentResolver
        val name = displayName(resolver, uri) ?: "shared-${index + 1}"
        val safeName = uniqueName(dir, sanitize(name))
        val file = File(dir, safeName)
        val size = resolver.openInputStream(uri)?.use { input ->
            file.outputStream().use { output -> input.copyTo(output) }
            file.length()
        } ?: throw IllegalArgumentException("cannot open $uri")
        val mime = resolver.getType(uri) ?: FileIntents.mimeFor(safeName)
        return IncomingItem(
            handle = UUID.randomUUID().toString(),
            name = safeName,
            size = size,
            mime = mime,
            file = file,
        )
    }

    private fun displayName(resolver: ContentResolver, uri: Uri): String? {
        runCatching {
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                ?.use { cursor ->
                    val column = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (column >= 0 && cursor.moveToFirst()) {
                        val value = cursor.getString(column)
                        if (!value.isNullOrBlank()) {
                            return value
                        }
                    }
                }
        }
        return uri.lastPathSegment?.substringAfterLast('/')?.takeIf { it.isNotBlank() }
    }

    private fun sanitize(name: String): String {
        val cleaned = name.replace('/', '_').replace('\u0000', '_').trim()
        return cleaned.take(180).ifBlank { "shared" }
    }

    private fun uniqueName(dir: File, name: String): String {
        if (!File(dir, name).exists()) {
            return name
        }
        val dot = name.lastIndexOf('.')
        val stem = if (dot > 0) name.substring(0, dot) else name
        val suffix = if (dot > 0) name.substring(dot) else ""
        var index = 2
        while (true) {
            val candidate = "$stem ($index)$suffix"
            if (!File(dir, candidate).exists()) {
                return candidate
            }
            index += 1
        }
    }

    private fun prune(context: Context) {
        val root = File(context.cacheDir, CACHE_DIR)
        val cutoff = System.currentTimeMillis() - MAX_AGE_MS
        root.listFiles()?.forEach { dir ->
            val id = dir.name
            val batch = batches[id]
            if (batch == null || batch.createdAt < cutoff) {
                batches.remove(id)?.permissions?.release()
                dirs.remove(id)
                runCatching { dir.deleteRecursively() }
            }
        }
    }

    private fun emit(callback: (WritableMap) -> Unit, batch: IncomingBatch) {
        val items = Arguments.createArray()
        batch.items.forEach { item ->
            items.pushMap(Arguments.createMap().apply {
                putString("handle", item.handle)
                putString("name", item.name)
                putDouble("size", item.size.toDouble())
                putString("mime", item.mime)
                putString("uri", item.uri(batch))
            })
        }
        val event = Arguments.createMap().apply {
            putString("type", if (batch.source == "drop") "drop/dropped" else "share/received")
            putString("handleId", batch.id)
            putString("source", batch.source)
            putArray("items", items)
            putDouble("x", batch.x.toDouble())
            putDouble("y", batch.y.toDouble())
        }
        callback(event)
    }

    private fun IncomingItem.uri(batch: IncomingBatch): String =
        "file://" + file.absolutePath

    private fun describe(batch: IncomingBatch): JSONObject {
        val items = JSONArray()
        batch.items.forEach { item ->
            items.put(JSONObject()
                .put("handle", item.handle)
                .put("name", item.name)
                .put("size", item.size)
                .put("mime", item.mime)
                .put("uri", item.uri(batch)))
        }
        return JSONObject()
            .put("handleId", batch.id)
            .put("source", batch.source)
            .put("items", items)
    }

    fun shutdown() {
        io.shutdownNow()
        runCatching { io.awaitTermination(1, TimeUnit.SECONDS) }
    }
}
