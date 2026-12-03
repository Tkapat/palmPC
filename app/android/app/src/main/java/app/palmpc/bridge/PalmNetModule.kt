package app.palmpc.bridge

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Point
import android.graphics.Typeface
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Log
import android.view.View
import android.view.WindowManager
import app.palmpc.NativePalmNetSpec
import app.palmpc.discovery.DiscoveryController
import app.palmpc.haptics.PalmHaptics
import app.palmpc.net.PalmHttpException
import app.palmpc.net.PalmNet
import app.palmpc.net.PalmUploader
import app.palmpc.pairing.PairedAgent
import app.palmpc.pairing.PairedStore
import app.palmpc.pairing.PalmPairing
import app.palmpc.pairing.PalmPairingException
import app.palmpc.security.PalmKeystore
import app.palmpc.storage.DragEvents
import app.palmpc.storage.FileIntents
import app.palmpc.storage.IncomingSources
import app.palmpc.storage.InternalDrag
import app.palmpc.storage.PalmStorage
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.module.annotations.ReactModule
import java.io.File
import java.io.FileOutputStream
import java.net.URLEncoder
import java.security.MessageDigest
import java.util.concurrent.Executors
import javax.net.ssl.SSLException
import org.json.JSONArray
import org.json.JSONObject

@ReactModule(name = PalmNetModule.NAME)
class PalmNetModule(private val context: ReactApplicationContext) :
    NativePalmNetSpec(context) {

    private val runtime = app.palmpc.PalmRuntime.get(context)
    private val keystore = runtime.keystore
    private val net = runtime.net
    private val pairing = runtime.pairing
    private val pairedStore = runtime.pairedStore
    private val discovery = runtime.discovery
    private val uploader = runtime.uploader
    private val storage = runtime.storage
    private val engine = runtime.engine
    private val io = Executors.newCachedThreadPool { runnable ->
        Thread(runnable, "palmpc-net").apply { isDaemon = true }
    }
    private var pendingPick: Promise? = null
    private var uiSink: (() -> Unit)? = null

    init {
        uiSink = runtime.addUiSink { event -> context.emitDeviceEvent(NATIVE_EVENT, event) }
        runtime.ensureStarted()
        context.addActivityEventListener(object : BaseActivityEventListener() {
            override fun onActivityResult(
                activity: Activity,
                requestCode: Int,
                resultCode: Int,
                data: Intent?,
            ) {
                if (requestCode != PICK_FILE_REQUEST) return
                val promise = pendingPick ?: return
                pendingPick = null
                val uri = data?.data
                if (resultCode != Activity.RESULT_OK || uri == null) {
                    promise.reject("cancelled", "File selection cancelled")
                    return
                }
                try {
                    promise.resolve(describe(uri))
                } catch (error: Throwable) {
                    promise.reject("invalid_request", error.message, error)
                }
            }
        })
        IncomingSources.setListener { event -> context.emitDeviceEvent(NATIVE_EVENT, event) }
        DragEvents.setListener { event -> context.emitDeviceEvent(NATIVE_EVENT, event) }
    }

    override fun ensureDeviceKey(promise: Promise) = async(promise) {
        val key = keystore.ensureKey()
        JSONObject()
            .put("fingerprint", key.fingerprint())
            .put("deviceId", key.deviceId())
            .toString()
    }

    override fun preparePairing(qrUri: String, promise: Promise) = async(promise) {
        pairing.prepare(qrUri, keystore.ensureKey())
    }

    override fun completePairing(deviceName: String, promise: Promise) = async(promise) {
        val result = pairing.complete(deviceName)
        val json = JSONObject(result)
        pairedStore.upsert(
            PairedAgent(
                agentId = json.getString("agent_id"),
                fp = json.getString("fp"),
                name = json.optString("agent_name"),
                lastHost = json.optString("host").takeIf { it.isNotEmpty() },
                lastPort = json.optInt("port", 0).takeIf { it in 1..65535 },
                pairedMs = System.currentTimeMillis(),
            ),
        )
        result
    }

    override fun startDiscovery(promise: Promise) = async(promise) {
        JSONObject().put("paired", discovery.start()).toString()
    }

    override fun stopDiscovery(promise: Promise) = async(promise) {
        discovery.stop()
        "{}"
    }

    override fun connectManual(host: String, port: Double, promise: Promise) = async(promise) {
        discovery.connectManual(host, port.toInt())
    }

    override fun getInfo(host: String, port: Double, pin: String, promise: Promise) =
        async(promise) { net.getInfo(host, port.toInt(), pin) }

    override fun getRoots(host: String, port: Double, pin: String, promise: Promise) =
        async(promise) { net.getRoots(host, port.toInt(), pin) }

    override fun request(
        host: String,
        port: Double,
        pin: String,
        method: String,
        path: String,
        body: String,
        promise: Promise,
    ) = async(promise) {
        net.request(
            host = host,
            port = port.toInt(),
            pin = pin,
            method = method,
            path = path,
            body = body.ifEmpty { null },
        )
    }

    override fun setSecureScreen(enabled: Boolean, promise: Promise) {
        val activity = context.currentActivity
        if (activity == null) {
            promise.reject("no_activity", "No foreground activity")
            return
        }
        activity.runOnUiThread {
            if (enabled) {
                activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
            } else {
                activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
            }
            promise.resolve("{}")
        }
    }

    override fun hapticsPlay(kind: String, mode: String, promise: Promise) {
        context.runOnUiQueueThread {
            try {
                PalmHaptics.play(context.currentActivity, kind, mode)
                promise.resolve(null)
            } catch (error: Throwable) {
                promise.reject("haptics", error.message, error)
            }
        }
    }

    override fun sourcesPending(promise: Promise) = async(promise) {
        IncomingSources.pending()
    }

    override fun sourcesDiscard(handleId: String, promise: Promise) = async(promise) {
        IncomingSources.discard(context, handleId)
        "{}"
    }

    override fun sourcesFinish(handleId: String, deleteOriginals: Boolean, promise: Promise) =
        async(promise) {
            IncomingSources.finish(context, handleId, deleteOriginals)
        }

    /**
     * Starts a system drag for an in-app selection. Using the platform drag channel (instead of
     * a JS gesture) keeps the app fully touchable with a second finger while the drag is held, so
     * the user can navigate or search before releasing on the destination folder.
     */
    override fun startDrag(
        label: String,
        count: Double,
        sessionId: String,
        promise: Promise,
    ) {
        val activity = context.currentActivity
        if (activity == null) {
            promise.reject("no_activity", "No foreground activity")
            return
        }
        UiThreadUtil.runOnUiThread {
            try {
                val uri = Uri.parse("palmpc://drag/$sessionId")
                val clip = ClipData.newRawUri(label, uri)
                val shadow = DragLabelShadow(
                    label = label,
                    count = count.toInt(),
                    density = activity.resources.displayMetrics.density,
                )
                val started = activity.window.decorView.startDragAndDrop(clip, shadow, null, 0)
                if (!started) Log.w("PalmDrop", "startDrag did not begin")
                if (started) {
                    InternalDrag.sessionId = sessionId
                    promise.resolve(null)
                } else {
                    promise.reject("drag_failed", "The system refused to start the drag")
                }
            } catch (error: Throwable) {
                promise.reject("drag_failed", error.message, error)
            }
        }
    }

    /**
     * Copies phone paths/content URIs into a phone directory without routing bytes through JS.
     * `mode = move` deletes the source only after its copy has been written successfully.
     */
    override fun copyLocal(
        sources: String,
        destDir: String,
        mode: String,
        promise: Promise,
    ) = async(promise) {
        val array = JSONArray(sources)
        val dest = File(destDir)
        if (!dest.exists() && !dest.mkdirs()) {
            throw IllegalArgumentException("cannot create $destDir")
        }
        val deleteSource = mode == "move"
        var copied = 0
        var failed = 0
        var kept = 0
        for (index in 0 until array.length()) {
            val item = array.getJSONObject(index)
            val uriText = item.optString("uri", "")
            val path = item.optString("path", "")
            val name = item.optString("name", "")
            val file = when {
                path.isNotBlank() -> File(path)
                uriText.startsWith("file://") -> Uri.parse(uriText).path?.let { File(it) }
                else -> null
            }
            try {
                val target = uniqueTarget(dest, name.ifBlank { file?.name ?: "file" })
                if (file != null) {
                    if (file.isDirectory) {
                        file.copyRecursively(target, overwrite = false)
                    } else {
                        file.copyTo(target, overwrite = false)
                    }
                } else {
                    val input = context.contentResolver.openInputStream(Uri.parse(uriText))
                        ?: throw IllegalArgumentException("cannot open $uriText")
                    input.use { source ->
                        FileOutputStream(target).use { output -> source.copyTo(output) }
                    }
                }
                copied += 1
                if (deleteSource) {
                    val removed = runCatching {
                        when {
                            file != null && file.isDirectory -> file.deleteRecursively()
                            file != null -> file.delete()
                            else -> context.contentResolver.delete(Uri.parse(uriText), null, null) > 0
                        }
                    }.getOrDefault(false)
                    if (!removed) {
                        kept += 1
                    }
                }
            } catch (error: Throwable) {
                failed += 1
            }
        }
        JSONObject()
            .put("copied", copied)
            .put("failed", failed)
            .put("kept", kept)
            .toString()
    }

    private fun uniqueTarget(dir: File, rawName: String): File {
        val name = rawName.replace('/', '_').ifBlank { "file" }
        var candidate = File(dir, name)
        if (!candidate.exists()) {
            return candidate
        }
        val dot = name.lastIndexOf('.')
        val stem = if (dot > 0) name.substring(0, dot) else name
        val suffix = if (dot > 0) name.substring(dot) else ""
        var index = 2
        while (true) {
            candidate = File(dir, "$stem ($index)$suffix")
            if (!candidate.exists()) {
                return candidate
            }
            index += 1
        }
    }

    private class DragLabelShadow(
        private val label: String,
        private val count: Int,
        private val density: Float,
    ) : View.DragShadowBuilder() {

        private var widthPx = 0
        private var heightPx = 0

        override fun onProvideShadowMetrics(
            outShadowSize: Point,
            outShadowTouchPoint: Point,
        ) {
            val text = if (count > 1) "$count items" else label
            widthPx = ((text.length.coerceAtMost(28) * 8 + 52) * density)
                .toInt()
                .coerceIn((112 * density).toInt(), (280 * density).toInt())
            heightPx = (46 * density).toInt()
            outShadowSize.set(widthPx, heightPx)
            outShadowTouchPoint.set(widthPx / 2, heightPx / 2)
        }

        override fun onDrawShadow(canvas: Canvas) {
            val paint = Paint(Paint.ANTI_ALIAS_FLAG)
            paint.color = Color.parseColor("#141416")
            val radius = 16f * density
            canvas.drawRoundRect(
                0f,
                0f,
                widthPx.toFloat(),
                heightPx.toFloat(),
                radius,
                radius,
                paint,
            )
            paint.color = Color.parseColor("#FF8A4C")
            canvas.drawCircle(20f * density, heightPx / 2f, 4f * density, paint)
            paint.color = Color.WHITE
            paint.textSize = 14f * density
            paint.typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            val maxWidth = widthPx - 44f * density
            var text = if (count > 1) "$count items" else label
            while (text.length > 4 && paint.measureText(text) > maxWidth) {
                text = text.dropLast(2) + "…"
            }
            val baseline = heightPx / 2f - (paint.descent() + paint.ascent()) / 2f
            canvas.drawText(text, 34f * density, baseline, paint)
        }
    }

    override fun pickFile(promise: Promise) {
        if (pendingPick != null) {
            promise.reject("busy", "A file picker is already open")
            return
        }
        val activity = context.currentActivity
        if (activity == null) {
            promise.reject("no_activity", "No foreground activity")
            return
        }
        pendingPick = promise
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        try {
            activity.startActivityForResult(intent, PICK_FILE_REQUEST)
        } catch (error: Throwable) {
            pendingPick = null
            promise.reject("internal", error.message, error)
        }
    }

    override fun uploadFile(
        host: String,
        port: Double,
        pin: String,
        root: String,
        dir: String,
        name: String,
        sourceUri: String,
        size: Double,
        mtimeMs: Double,
        conflict: String,
        promise: Promise,
    ) = async(promise) {
        uploader.upload(
            host = host,
            port = port.toInt(),
            pin = pin,
            root = root,
            dir = dir,
            name = name,
            sourceUri = sourceUri,
            size = size.toLong(),
            mtimeMs = mtimeMs.toLong(),
            conflict = conflict,
        )
    }

    override fun getThumbnail(
        host: String,
        port: Double,
        pin: String,
        root: String,
        path: String,
        size: Double,
        promise: Promise,
    ) = async(promise) {
        val encodedRoot = URLEncoder.encode(root, "UTF-8")
        val encodedPath = URLEncoder.encode(path, "UTF-8")
        val response = net.execute(
            host = host,
            port = port.toInt(),
            pin = pin,
            method = "GET",
            path = "/v1/fs/$encodedRoot/thumb?path=$encodedPath&size=${size.toInt()}",
        )
        val etag = response.headers["etag"].orEmpty()
        val digest = MessageDigest.getInstance("SHA-256")
            .digest("$root\u0000$path\u0000${size.toInt()}\u0000$etag".toByteArray())
        val key = digest.joinToString("") { "%02x".format(it.toInt() and 0xff) }
        val dir = File(context.cacheDir, "thumbs").apply { mkdirs() }
        val file = File(dir, "$key.jpg")
        file.writeBytes(response.body)
        JSONObject()
            .put("uri", "file://${file.absolutePath}")
            .put("etag", etag)
            .toString()
    }

    override fun hasAllFilesAccess(promise: Promise) = async(promise) {
        JSONObject().put("granted", storage.hasAccess()).toString()
    }

    override fun openAllFilesSettings(promise: Promise) = async(promise) {
        JSONObject().put("opened", storage.openSettings()).toString()
    }

    override fun getPhoneRoots(promise: Promise) = async(promise) { storage.roots() }

    override fun listPhoneDir(
        path: String,
        offset: Double,
        limit: Double,
        promise: Promise,
    ) = async(promise) { storage.list(path, offset.toInt(), limit.toInt()) }

    override fun createPhoneDir(path: String, promise: Promise) =
        async(promise) { storage.createDir(path) }

    override fun ensurePhoneDir(path: String, promise: Promise) =
        async(promise) { storage.ensureDir(path) }

    override fun deletePhonePath(path: String, promise: Promise) =
        async(promise) { storage.delete(path) }

    override fun searchPhone(
        rootPath: String,
        query: String,
        limit: Double,
        promise: Promise,
    ) = async(promise) { storage.search(rootPath, query, limit.toInt()) }

    override fun getPhoneFileUri(path: String, promise: Promise) = async(promise) {
        val file = File(path)
        require(file.isFile) { "not a file" }
        JSONObject()
            .put("uri", FileIntents.uriFor(context, file).toString())
            .put("mime", FileIntents.mimeFor(file.name))
            .put("name", file.name)
            .toString()
    }

    override fun downloadLaptopFile(
        host: String,
        port: Double,
        pin: String,
        root: String,
        path: String,
        name: String,
        promise: Promise,
    ) = async(promise) {
        val dir = File(context.cacheDir, "shared").apply { mkdirs() }
        val safeName = name
            .replace(Regex("[^A-Za-z0-9._ -]"), "_")
            .ifBlank { "file" }
        val target = File(dir, "${System.currentTimeMillis()}-$safeName")
        val encodedRoot = URLEncoder.encode(root, "UTF-8")
        val encodedPath = URLEncoder.encode(path, "UTF-8")
        FileOutputStream(target).use { sink ->
            net.download(
                host = host,
                port = port.toInt(),
                pin = pin,
                path = "/v1/fs/$encodedRoot/file?path=$encodedPath",
                sink = sink,
            )
        }
        JSONObject()
            .put("uri", FileIntents.uriFor(context, target).toString())
            .put("mime", FileIntents.mimeFor(name))
            .put("name", name)
            .toString()
    }

    override fun downloadLaptopFileTo(
        host: String,
        port: Double,
        pin: String,
        root: String,
        path: String,
        destPath: String,
        promise: Promise,
    ) = async(promise) {
        val target = storage.prepareNewFile(destPath)
        val encodedRoot = URLEncoder.encode(root, "UTF-8")
        val encodedPath = URLEncoder.encode(path, "UTF-8")
        FileOutputStream(target).use { sink ->
            net.download(
                host = host,
                port = port.toInt(),
                pin = pin,
                path = "/v1/fs/$encodedRoot/file?path=$encodedPath",
                sink = sink,
            )
        }
        JSONObject()
            .put("path", target.absolutePath)
            .put("size", target.length())
            .toString()
    }

    override fun openFileUri(uri: String, mime: String, promise: Promise) = async(promise) {
        val resolved = mime.ifBlank { "application/octet-stream" }
        JSONObject().put("opened", FileIntents.open(context, uri, resolved)).toString()
    }

    override fun shareFileUri(
        uri: String,
        mime: String,
        title: String,
        promise: Promise,
    ) = async(promise) {
        val resolved = mime.ifBlank { "application/octet-stream" }
        JSONObject().put("shared", FileIntents.share(context, uri, resolved, title)).toString()
    }

    override fun transfersEnqueue(spec: String, promise: Promise) = async(promise) {
        val batchId = engine.enqueue(spec)
        app.palmpc.transfer.PalmTransferService.start(context)
        batchId
    }

    override fun transfersPause(batchId: String, promise: Promise) = async(promise) {
        engine.pause(batchId)
        null
    }

    override fun transfersResume(batchId: String, promise: Promise) = async(promise) {
        engine.resume(batchId)
        app.palmpc.transfer.PalmTransferService.start(context)
        null
    }

    override fun transfersCancel(batchId: String, promise: Promise) = async(promise) {
        engine.cancel(batchId)
        null
    }

    override fun transfersRetryFailed(batchId: String, promise: Promise) = async(promise) {
        engine.retryFailed(batchId)
        app.palmpc.transfer.PalmTransferService.start(context)
        null
    }

    override fun transfersClearFinished(promise: Promise) = async(promise) {
        engine.clearFinished()
        null
    }

    override fun transfersResolveConflict(
        itemId: String,
        action: String,
        applyToBatch: Boolean,
        promise: Promise,
    ) = async(promise) {
        engine.resolveConflict(itemId, action, applyToBatch)
        app.palmpc.transfer.PalmTransferService.start(context)
        null
    }

    override fun transfersDeleteOriginals(batchId: String, promise: Promise) = async(promise) {
        engine.deleteOriginals(batchId).toDouble()
    }

    override fun transfersSnapshot(promise: Promise) = async(promise) {
        engine.snapshot()
    }

    private fun describe(uri: Uri): String {
        var name = uri.lastPathSegment ?: "file"
        var size = -1L
        var mtime = -1L
        context.contentResolver
            .query(uri, null, null, null, null)
            ?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (nameIndex >= 0 && !cursor.isNull(nameIndex)) {
                        name = cursor.getString(nameIndex) ?: name
                    }
                    val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) {
                        size = cursor.getLong(sizeIndex)
                    }
                    val mtimeIndex = cursor.getColumnIndex("last_modified")
                    if (mtimeIndex >= 0 && !cursor.isNull(mtimeIndex)) {
                        mtime = cursor.getLong(mtimeIndex)
                    }
                }
            }
        if (size < 0) {
            size = streamSize(uri)
        }
        return JSONObject()
            .put("uri", uri.toString())
            .put("name", name)
            .put("size", size)
            .put("mtimeMs", mtime)
            .toString()
    }

    private fun streamSize(uri: Uri): Long {
        context.contentResolver.openAssetFileDescriptor(uri, "r")?.use { descriptor ->
            if (descriptor.length >= 0) return descriptor.length
        }
        var total = 0L
        context.contentResolver.openInputStream(uri)?.use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                total += read
            }
        } ?: throw IllegalArgumentException("cannot open $uri")
        return total
    }

    private fun <T> async(promise: Promise, block: () -> T) {
        io.execute {
            try {
                promise.resolve(block())
            } catch (e: Throwable) {
                promise.reject(codeFor(e), e.message ?: e.javaClass.simpleName, e)
            }
        }
    }

    override fun invalidate() {
        IncomingSources.setListener(null)
        DragEvents.setListener(null)
        uiSink?.invoke()
        uiSink = null
        io.shutdownNow()
        super.invalidate()
    }

    private fun codeFor(error: Throwable): String = when (error) {
        is PalmHttpException -> error.code
        is PalmPairingException -> error.code
        is SSLException -> "tls_error"
        is IllegalArgumentException -> "invalid_request"
        else -> "internal"
    }

    companion object {
        const val NAME = NativePalmNetSpec.NAME
        const val NATIVE_EVENT = "palmpc/event"
        private const val PICK_FILE_REQUEST = 47_201
    }
}
