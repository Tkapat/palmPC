package app.palmpc

import java.io.BufferedReader
import java.io.Closeable
import java.io.InputStreamReader
import java.net.InetAddress
import java.security.KeyStore
import java.security.SecureRandom
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import javax.net.ssl.SSLSocket

/**
 * Minimal pairing listener used only by tests. Unlike the main-API test server it does NOT request
 * a client certificate (SPEC §4/§5: the phone is not paired yet) and it captures the POST body so
 * the proof can be checked against the vectors.
 */
class PairingTestServer(
    server: TestIdentity,
    private val responseBody: String,
) : Closeable {

    private val closed = AtomicBoolean(false)
    private val executor = Executors.newCachedThreadPool()
    private val serverSocket: SSLServerSocket
    private val bodyLatch = CountDownLatch(1)

    @Volatile
    private var capturedBody: String? = null

    init {
        val keyStore = KeyStore.getInstance("PKCS12").apply {
            load(null, null)
            setKeyEntry(
                "server",
                server.keyPair.private,
                charArrayOf(),
                arrayOf(server.certificate),
            )
        }
        val keyManagers = KeyManagerFactory.getInstance(
            KeyManagerFactory.getDefaultAlgorithm(),
        ).apply { init(keyStore, charArrayOf()) }.keyManagers

        val context = SSLContext.getInstance("TLS").apply {
            init(keyManagers, null, SecureRandom())
        }
        serverSocket = context.serverSocketFactory.createServerSocket(
            0,
            50,
            InetAddress.getByName("127.0.0.1"),
        ) as SSLServerSocket
        serverSocket.enabledProtocols = arrayOf("TLSv1.3")
        serverSocket.needClientAuth = false
        start()
    }

    val port: Int get() = serverSocket.localPort

    fun awaitBody(timeoutMs: Long = 5_000): String {
        bodyLatch.await(timeoutMs, TimeUnit.MILLISECONDS)
        return capturedBody.orEmpty()
    }

    private fun start() {
        executor.execute {
            while (!closed.get()) {
                val socket = try {
                    serverSocket.accept() as SSLSocket
                } catch (_: Exception) {
                    if (closed.get()) return@execute else continue
                }
                executor.execute { serve(socket) }
            }
        }
    }

    private fun serve(socket: SSLSocket) {
        socket.use {
            try {
                val reader = BufferedReader(InputStreamReader(socket.inputStream, Charsets.UTF_8))
                val requestLine = reader.readLine() ?: return
                if (!requestLine.startsWith("POST /v1/pair ")) {
                    respond(socket, 404, """{"error":{"code":"not_found"}}""")
                    return
                }
                var contentLength = 0
                while (true) {
                    val line = reader.readLine() ?: break
                    if (line.isEmpty()) break
                    if (line.startsWith("Content-Length:", ignoreCase = true)) {
                        contentLength = line.substringAfter(':').trim().toIntOrNull() ?: 0
                    }
                }
                val chars = CharArray(contentLength)
                var read = 0
                while (read < contentLength) {
                    val count = reader.read(chars, read, contentLength - read)
                    if (count < 0) break
                    read += count
                }
                capturedBody = String(chars, 0, read)
                bodyLatch.countDown()
                respond(socket, 200, responseBody)
            } catch (_: Exception) {
                // A failed handshake is the expected result in negative tests.
            }
        }
    }

    private fun respond(socket: SSLSocket, status: Int, payload: String) {
        val bytes = payload.toByteArray(Charsets.UTF_8)
        val reason = if (status == 200) "OK" else "Not Found"
        val head = buildString {
            append("HTTP/1.1 ").append(status).append(' ').append(reason).append("\r\n")
            append("Content-Type: application/json\r\n")
            append("Content-Length: ").append(bytes.size).append("\r\n")
            append("Connection: close\r\n\r\n")
        }.toByteArray(Charsets.UTF_8)
        socket.outputStream.write(head)
        socket.outputStream.write(bytes)
        socket.outputStream.flush()
    }

    override fun close() {
        closed.set(true)
        runCatching { serverSocket.close() }
        executor.shutdownNow()
    }
}
