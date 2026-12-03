package app.palmpc.net

import app.palmpc.security.KeyMaterial
import app.palmpc.security.Pins
import app.palmpc.transfer.TransferPaused
import java.io.OutputStream
import java.security.SecureRandom
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import okhttp3.ConnectionSpec
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.TlsVersion

data class PalmResponse(
    val statusCode: Int,
    val headers: Map<String, String>,
    val body: ByteArray,
)

/** Outcome of [PalmNet.downloadToFile]. `bytesWritten` counts only this attempt's bytes. */
data class DownloadResult(
    val resumed: Boolean,
    val complete: Boolean,
    val etag: String?,
    val totalSize: Long,
    val bytesWritten: Long,
)

/**
 * mTLS + pinned HTTPS client. All sockets stay in Kotlin.
 *
 * Trust rules:
 *  - the leaf server certificate SPKI must equal the pinned SHA-256, or the handshake fails;
 *  - the device certificate is presented from [keyMaterialProvider] and is never exported;
 *  - TLS 1.3 is mandatory, HTTP/1.1 is the only protocol;
 *  - redirects are not followed, so a pin can never be "helped" to a different endpoint.
 *
 * Hostname verification is skipped only because the pin above is verified.
 */
class PalmNet(
    private val keyMaterialProvider: () -> KeyMaterial,
) {

    fun client(pin: String): OkHttpClient = buildClient(pin, READ_TIMEOUT_SECONDS)

    /**
     * Pairing requests block while the human types `y`/`N` on the laptop, so they need a longer
     * read timeout than the regular API. Everything else stays identical, including the pin.
     */
    fun pairingClient(pin: String): OkHttpClient =
        buildClient(pin, PAIRING_READ_TIMEOUT_SECONDS)

    /** Short-timeout client for discovery probes so one dead hint cannot stall the loop. */
    fun probeClient(pin: String): OkHttpClient =
        buildClient(pin, PROBE_TIMEOUT_SECONDS, PROBE_TIMEOUT_SECONDS)

    private fun buildClient(
        pin: String,
        readTimeoutSeconds: Long,
        connectTimeoutSeconds: Long = CONNECT_TIMEOUT_SECONDS,
    ): OkHttpClient {
        val pinBytes = Pins.decode(pin)
        val trustManager = PinnedTrustManager(pinBytes)
        val sslContext = SSLContext.getInstance("TLS").apply {
            init(
                arrayOf(ClientKeyManager(keyMaterialProvider())),
                arrayOf(trustManager),
                SecureRandom(),
            )
        }

        val spec = ConnectionSpec.Builder(ConnectionSpec.MODERN_TLS)
            .tlsVersions(TlsVersion.TLS_1_3)
            .build()

        return OkHttpClient.Builder()
            .sslSocketFactory(sslContext.socketFactory, trustManager)
            .hostnameVerifier { _, _ -> true }
            .connectionSpecs(listOf(spec))
            .protocols(listOf(Protocol.HTTP_1_1))
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .connectTimeout(connectTimeoutSeconds, TimeUnit.SECONDS)
            .readTimeout(readTimeoutSeconds, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .build()
    }

    fun request(
        host: String,
        port: Int,
        pin: String,
        method: String,
        path: String,
        body: String? = null,
        client: OkHttpClient = client(pin),
    ): String = execute(
        host = host,
        port = port,
        pin = pin,
        method = method,
        path = path,
        body = body?.toByteArray(Charsets.UTF_8),
        contentType = JSON,
        client = client,
    ).body.toString(Charsets.UTF_8)

    fun execute(
        host: String,
        port: Int,
        pin: String,
        method: String,
        path: String,
        headers: Map<String, String> = emptyMap(),
        body: ByteArray? = null,
        contentType: okhttp3.MediaType = OCTETS,
        client: OkHttpClient = client(pin),
    ): PalmResponse {
        val url = buildUrl(host, port, path)
        val verb = method.uppercase()
        val requestBody = when {
            verb == "GET" || verb == "HEAD" -> null
            body == null -> ByteArray(0).toRequestBody(contentType)
            else -> body.toRequestBody(contentType)
        }
        val builder = Request.Builder()
            .url(url)
            .method(verb, requestBody)
        headers.forEach { (name, value) -> builder.header(name, value) }

        client.newCall(builder.build()).execute().use { response ->
            val bytes = response.body?.bytes() ?: ByteArray(0)
            val responseHeaders = response.headers
                .toMultimap()
                .mapKeys { (name, _) -> name.lowercase() }
                .mapValues { (_, values) -> values.firstOrNull().orEmpty() }
            if (!response.isSuccessful) {
                throw PalmHttpException(
                    response.code,
                    bytes.toString(Charsets.UTF_8),
                    responseHeaders,
                )
            }
            return PalmResponse(response.code, responseHeaders, bytes)
        }
    }

    fun getInfo(
        host: String,
        port: Int,
        pin: String,
        client: OkHttpClient = client(pin),
    ): String = request(host, port, pin, "GET", "/v1/info", client = client)

    fun getRoots(host: String, port: Int, pin: String): String =
        request(host, port, pin, "GET", "/v1/roots")

    /**
     * Streams a download straight to [sink] in fixed-size chunks. File bytes never land in a
     * single in-memory array and never cross the React Native bridge.
     */
    fun download(
        host: String,
        port: Int,
        pin: String,
        path: String,
        sink: OutputStream,
    ): Map<String, String> {
        val request = Request.Builder().url(buildUrl(host, port, path)).get().build()
        client(pin).newCall(request).execute().use { response ->
            val responseHeaders = response.headers
                .toMultimap()
                .mapKeys { (name, _) -> name.lowercase() }
                .mapValues { (_, values) -> values.firstOrNull().orEmpty() }
            if (!response.isSuccessful) {
                val bytes = response.body?.bytes() ?: ByteArray(0)
                throw PalmHttpException(
                    response.code,
                    bytes.toString(Charsets.UTF_8),
                    responseHeaders,
                )
            }
            val body = response.body ?: throw PalmHttpException(500, "empty body", responseHeaders)
            body.byteStream().use { input -> input.copyTo(sink, 64 * 1024) }
            return responseHeaders
        }
    }

    /**
     * Streams a resumable download into [partFile]. A `Range` is only sent when both an offset
     * and an ETag are supplied, so a changed remote file can never be appended to a stale part.
     */
    fun downloadToFile(
        host: String,
        port: Int,
        pin: String,
        path: String,
        offset: Long,
        etag: String?,
        partFile: java.io.File,
        onProgress: (Long) -> Unit = {},
        isCancelled: () -> Boolean = { false },
    ): DownloadResult {
        val requestBuilder = Request.Builder().url(buildUrl(host, port, path)).get()
        if (offset > 0 && etag != null) {
            requestBuilder.header("Range", "bytes=$offset-")
            requestBuilder.header("If-Range", etag)
        }
        return client(pin).newCall(requestBuilder.build()).execute().use { response ->
            val responseHeaders = response.headers
                .toMultimap()
                .mapKeys { (name, _) -> name.lowercase() }
                .mapValues { (_, values) -> values.firstOrNull().orEmpty() }
            val responseEtag = responseHeaders["etag"]?.trim()?.trim('"')
            when (response.code) {
                200 -> {
                    val body = response.body
                        ?: throw PalmHttpException(500, "empty body", responseHeaders)
                    val declared = body.contentLength().takeIf { it >= 0 } ?: -1L
                    val written = copyToFile(
                        stream = body.byteStream(),
                        partFile = partFile,
                        append = false,
                        from = 0L,
                        onProgress = onProgress,
                        isCancelled = isCancelled,
                    )
                    if (declared in 1 until written) {
                        throw PalmHttpException(500, "short body", responseHeaders)
                    }
                    DownloadResult(
                        resumed = false,
                        complete = false,
                        etag = responseEtag,
                        totalSize = declared.takeIf { it >= 0 } ?: written,
                        bytesWritten = written,
                    )
                }
                206 -> {
                    val body = response.body
                        ?: throw PalmHttpException(500, "empty body", responseHeaders)
                    val total = responseHeaders["content-range"]
                        ?.substringAfter('/', "")
                        ?.trim()
                        ?.toLongOrNull()
                        ?: -1L
                    val written = copyToFile(
                        stream = body.byteStream(),
                        partFile = partFile,
                        append = true,
                        from = offset,
                        onProgress = onProgress,
                        isCancelled = isCancelled,
                    )
                    DownloadResult(
                        resumed = true,
                        complete = false,
                        etag = responseEtag,
                        totalSize = total.takeIf { it >= 0 } ?: written,
                        bytesWritten = written - offset,
                    )
                }
                416 -> {
                    val total = responseHeaders["content-range"]
                        ?.substringAfter('/', "")
                        ?.trim()
                        ?.toLongOrNull()
                    if (total != null && total == offset) {
                        DownloadResult(
                            resumed = false,
                            complete = true,
                            etag = responseEtag,
                            totalSize = total,
                            bytesWritten = 0,
                        )
                    } else {
                        throw PalmHttpException(response.code, "bad_range", responseHeaders)
                    }
                }
                else -> {
                    val bytes = response.body?.bytes() ?: ByteArray(0)
                    throw PalmHttpException(response.code, bytes.toString(Charsets.UTF_8), responseHeaders)
                }
            }
        }
    }

    private fun copyToFile(
        stream: java.io.InputStream,
        partFile: java.io.File,
        append: Boolean,
        from: Long,
        onProgress: (Long) -> Unit,
        isCancelled: () -> Boolean,
    ): Long {
        var written = from
        java.io.FileOutputStream(partFile, append).use { sink ->
            stream.use { input ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    if (isCancelled()) {
                        throw TransferPaused()
                    }
                    val read = input.read(buffer)
                    if (read < 0) break
                    sink.write(buffer, 0, read)
                    written += read
                    onProgress(written)
                }
            }
        }
        return written
    }

    private fun buildUrl(host: String, port: Int, path: String): HttpUrl {
        val raw = path.trim()
        require(raw.startsWith("/")) { "API path must start with '/'" }
        val queryAt = raw.indexOf('?')
        val encodedPath = if (queryAt >= 0) raw.substring(0, queryAt) else raw
        val encodedQuery = if (queryAt >= 0) raw.substring(queryAt + 1) else null
        return HttpUrl.Builder()
            .scheme("https")
            .host(host)
            .port(port)
            .encodedPath(encodedPath)
            .apply { if (!encodedQuery.isNullOrEmpty()) encodedQuery(encodedQuery) }
            .build()
    }

    private companion object {
        val JSON = "application/json; charset=utf-8".toMediaType()
        val OCTETS = "application/octet-stream".toMediaType()
        const val READ_TIMEOUT_SECONDS = 30L
        const val PAIRING_READ_TIMEOUT_SECONDS = 150L
        const val PROBE_TIMEOUT_SECONDS = 5L
        const val CONNECT_TIMEOUT_SECONDS = 10L
    }
}
