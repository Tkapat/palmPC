package app.palmpc.net

import android.content.ContentResolver
import android.net.Uri
import android.util.Log
import app.palmpc.transfer.TransferPaused
import java.io.File
import java.io.InputStream
import java.security.MessageDigest
import okhttp3.MediaType.Companion.toMediaType
import org.json.JSONObject

/**
 * Resumable upload driver. File bytes are read here and written straight to the socket; they never
 * cross the React Native bridge. The server's Upload-Offset is authoritative after every PATCH.
 */
class PalmUploader(
    private val net: PalmNet,
    private val resolver: ContentResolver,
) {
    fun upload(
        host: String,
        port: Int,
        pin: String,
        root: String,
        dir: String,
        name: String,
        sourceUri: String,
        size: Long,
        mtimeMs: Long,
        conflict: String,
        existingUploadId: String? = null,
        sha256Hex: String? = null,
        onSession: (String) -> Unit = {},
        onProgress: (Long) -> Unit = {},
        isCancelled: () -> Boolean = { false },
    ): String {
        val uri = Uri.parse(sourceUri)
        val sha256 = sha256Hex ?: sha256(uri)
        var uploadId = existingUploadId
        var offset = -1L
        var chunkSize = DEFAULT_CHUNK
        if (uploadId != null) {
            offset = try {
                val status = JSONObject(
                    net.request(host, port, pin, "GET", "/v1/uploads/$uploadId"),
                )
                chunkSize = status.optInt("chunk_size", DEFAULT_CHUNK).coerceAtLeast(1)
                status.optLong("offset", 0L)
            } catch (error: PalmHttpException) {
                if (error.code == "not_found") {
                    -1L
                } else {
                    throw error
                }
            }
            Log.i(TAG, "resume $uploadId at $offset of $size")
        }
        if (uploadId == null || offset < 0) {
            val createBody = JSONObject()
                .put("root", root)
                .put("dir", dir)
                .put("name", name)
                .put("size", size)
                .put("conflict", conflict)
                .apply { if (mtimeMs >= 0) put("mtime_ms", mtimeMs) }
                .toString()
            val created = JSONObject(
                net.request(host, port, pin, "POST", "/v1/uploads", createBody),
            )
            uploadId = created.getString("upload_id")
            Log.i(TAG, "new upload $uploadId for $size bytes (was $existingUploadId)")
            onSession(uploadId)
            chunkSize = created.optInt("chunk_size", DEFAULT_CHUNK).coerceAtLeast(1)
            offset = headOffset(host, port, pin, uploadId)
        }
        val session = uploadId ?: throw IllegalStateException("missing upload session")
        onProgress(offset)
        while (offset < size) {
            if (isCancelled()) {
                throw TransferPaused()
            }
            val remaining = size - offset
            val wanted = minOf(chunkSize.toLong(), remaining).toInt()
            val chunk = readChunk(uri, offset, wanted)
            if (chunk.isEmpty()) {
                throw IllegalStateException("source ended at $offset of $size")
            }
            try {
                val response = net.execute(
                    host = host,
                    port = port,
                    pin = pin,
                    method = "PATCH",
                    path = "/v1/uploads/$session",
                    headers = mapOf(
                        "Upload-Offset" to offset.toString(),
                        "Content-Type" to "application/offset+octet-stream",
                    ),
                    body = chunk,
                    contentType = OCTETS,
                )
                offset = response.headers["upload-offset"]?.toLongOrNull()
                    ?: (offset + chunk.size)
            } catch (e: PalmHttpException) {
                if (e.code != "offset_mismatch") throw e
                offset = e.header("Upload-Offset")?.toLongOrNull()
                    ?: headOffset(host, port, pin, session)
            }
            onProgress(offset)
        }

        if (isCancelled()) {
            throw TransferPaused()
        }
        val finishBody = JSONObject().put("sha256", sha256).toString()
        return net.request(host, port, pin, "POST", "/v1/uploads/$session/finish", finishBody)
    }

    private fun headOffset(host: String, port: Int, pin: String, uploadId: String): Long {
        val response = net.execute(
            host = host,
            port = port,
            pin = pin,
            method = "HEAD",
            path = "/v1/uploads/$uploadId",
        )
        return response.headers["upload-offset"]?.toLongOrNull() ?: 0L
    }

    private fun sha256(uri: Uri): String {
        val digest = MessageDigest.getInstance("SHA-256")
        stream(uri).use { input ->
            val buffer = ByteArray(BUFFER)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }

    private fun readChunk(uri: Uri, offset: Long, length: Int): ByteArray {
        stream(uri).use { input ->
            skipFully(input, offset)
            val buffer = ByteArray(length)
            var total = 0
            while (total < length) {
                val read = input.read(buffer, total, length - total)
                if (read < 0) break
                total += read
            }
            return if (total == length) buffer else buffer.copyOf(total)
        }
    }

    private fun stream(uri: Uri): InputStream =
        if (uri.scheme == "file") {
            val path = uri.path ?: throw IllegalArgumentException("cannot open $uri")
            File(path).inputStream()
        } else {
            resolver.openInputStream(uri) ?: throw IllegalArgumentException("cannot open $uri")
        }

    private fun skipFully(input: java.io.InputStream, count: Long) {
        var remaining = count
        while (remaining > 0) {
            val skipped = input.skip(remaining)
            if (skipped > 0) {
                remaining -= skipped
            } else if (input.read() >= 0) {
                remaining -= 1
            } else {
                throw IllegalStateException("source ended before offset $count")
            }
        }
    }

    private companion object {
        const val TAG = "PalmUpload"
        const val DEFAULT_CHUNK = 8 * 1024 * 1024
        const val BUFFER = 64 * 1024
        val OCTETS = "application/offset+octet-stream".toMediaType()
    }
}
