package app.palmpc

import java.io.BufferedReader
import java.io.Closeable
import java.io.InputStreamReader
import java.net.InetAddress
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import javax.net.ssl.SSLSocket
import javax.net.ssl.X509TrustManager
import okio.ByteString.Companion.toByteString

/**
 * Minimal HTTPS server used only by tests. It speaks HTTP/1.1, requires a client certificate, and
 * only trusts the SPKI digests handed to it. This is the local stand-in for the reference
 * server while the agent/reference server is not available.
 */
class TestTlsServer(
    server: TestIdentity,
    trustedClientSpki: Set<ByteArray>,
    private val routes: Map<String, String>,
) : Closeable {

    private val closed = AtomicBoolean(false)
    private val clientCertRejected = AtomicBoolean(false)
    private val executor = Executors.newCachedThreadPool()
    private val serverSocket: SSLServerSocket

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

        val trustManager = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                val leaf = chain?.firstOrNull() ?: throw CertificateException("no client cert")
                val spki = MessageDigest.getInstance("SHA-256")
                    .digest(leaf.publicKey.encoded)
                val trusted = trustedClientSpki.any { MessageDigest.isEqual(it, spki) }
                if (!trusted) {
                    clientCertRejected.set(true)
                    throw CertificateException("unpaired client certificate")
                }
            }

            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                throw CertificateException("n/a")
            }

            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        }

        val context = SSLContext.getInstance("TLS").apply {
            init(keyManagers, arrayOf(trustManager), SecureRandom())
        }
        serverSocket = context.serverSocketFactory.createServerSocket(
            0,
            50,
            InetAddress.getByName("127.0.0.1"),
        ) as SSLServerSocket
        serverSocket.enabledProtocols = arrayOf("TLSv1.3")
        serverSocket.needClientAuth = true
        start()
    }

    val port: Int get() = serverSocket.localPort

    fun wasClientCertRejected(): Boolean = clientCertRejected.get()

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
                val path = requestLine.split(' ').getOrNull(1) ?: return
                while (true) {
                    val line = reader.readLine() ?: break
                    if (line.isEmpty()) break
                }

                val body = routes[path]
                val status = if (body == null) "404 Not Found" else "200 OK"
                val payload = body ?: """{"error":{"code":"not_found","message":"no route"}}"""
                val bytes = payload.toByteArray(Charsets.UTF_8)
                val head = buildString {
                    append("HTTP/1.1 ").append(status).append("\r\n")
                    append("Content-Type: application/json\r\n")
                    append("Content-Length: ").append(bytes.size).append("\r\n")
                    append("Connection: close\r\n\r\n")
                }.toByteArray(Charsets.UTF_8)
                socket.outputStream.write(head)
                socket.outputStream.write(bytes)
                socket.outputStream.flush()
            } catch (_: Exception) {
                // A failed handshake is the expected result in the negative tests.
            }
        }
    }

    override fun close() {
        closed.set(true)
        runCatching { serverSocket.close() }
        executor.shutdownNow()
    }

    companion object {
        fun spkiSha256(identity: TestIdentity): ByteArray =
            MessageDigest.getInstance("SHA-256").digest(identity.certificate.publicKey.encoded)

        fun spkiBase64(identity: TestIdentity): String =
            spkiSha256(identity).toByteString().base64Url()
    }
}
