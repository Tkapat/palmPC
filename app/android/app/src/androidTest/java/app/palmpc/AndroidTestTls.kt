package app.palmpc

import java.io.BufferedReader
import java.io.Closeable
import java.io.InputStreamReader
import java.math.BigInteger
import java.net.InetAddress
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.Security
import java.security.cert.X509Certificate
import java.time.Instant
import java.util.Date
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import javax.net.ssl.SSLSocket
import javax.net.ssl.X509TrustManager
import okio.ByteString.Companion.toByteString
import org.bouncycastle.asn1.x500.X500Name
import org.bouncycastle.cert.jcajce.JcaX509CertificateConverter
import org.bouncycastle.cert.jcajce.JcaX509v3CertificateBuilder
import org.bouncycastle.jce.provider.BouncyCastleProvider
import org.bouncycastle.operator.jcajce.JcaContentSignerBuilder

data class AndroidTestIdentity(val keyPair: KeyPair, val certificate: X509Certificate)

object AndroidTestCertificates {
    init {
        if (Security.getProvider(BouncyCastleProvider.PROVIDER_NAME) == null) {
            Security.addProvider(BouncyCastleProvider())
        }
    }

    fun newIdentity(commonName: String): AndroidTestIdentity {
        val keyPair = KeyPairGenerator.getInstance("EC").apply {
            initialize(256, SecureRandom())
        }.generateKeyPair()
        val subject = X500Name("CN=$commonName")
        val now = Instant.now()
        val builder = JcaX509v3CertificateBuilder(
            subject,
            BigInteger(64, SecureRandom()),
            Date.from(now.minusSeconds(60)),
            Date.from(now.plusSeconds(3600)),
            subject,
            keyPair.public,
        )
        val signer = JcaContentSignerBuilder("SHA256withECDSA").build(keyPair.private)
        return AndroidTestIdentity(
            keyPair,
            JcaX509CertificateConverter().getCertificate(builder.build(signer)),
        )
    }
}

class AndroidTestTlsServer(
    server: AndroidTestIdentity,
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
                val leaf = chain?.firstOrNull()
                    ?: throw java.security.cert.CertificateException("no client cert")
                val spki = MessageDigest.getInstance("SHA-256")
                    .digest(leaf.publicKey.encoded)
                if (trustedClientSpki.none { MessageDigest.isEqual(it, spki) }) {
                    clientCertRejected.set(true)
                    throw java.security.cert.CertificateException("unpaired client certificate")
                }
            }

            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                throw java.security.cert.CertificateException("n/a")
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

    val port: Int get() = serverSocket.localPort

    fun wasClientCertRejected(): Boolean = clientCertRejected.get()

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
                val payload = routes[path]
                    ?: """{"error":{"code":"not_found","message":"no route"}}"""
                val bytes = payload.toByteArray(Charsets.UTF_8)
                val head = buildString {
                    append("HTTP/1.1 ").append(if (routes.containsKey(path)) "200 OK" else "404 Not Found")
                        .append("\r\n")
                    append("Content-Type: application/json\r\n")
                    append("Content-Length: ").append(bytes.size).append("\r\n")
                    append("Connection: close\r\n\r\n")
                }.toByteArray(Charsets.UTF_8)
                socket.outputStream.write(head)
                socket.outputStream.write(bytes)
                socket.outputStream.flush()
            } catch (_: Exception) {
                // expected for negative handshake tests
            }
        }
    }

    override fun close() {
        closed.set(true)
        runCatching { serverSocket.close() }
        executor.shutdownNow()
    }

    companion object {
        fun spkiSha256(identity: AndroidTestIdentity): ByteArray =
            MessageDigest.getInstance("SHA-256").digest(identity.certificate.publicKey.encoded)

        fun spkiBase64(identity: AndroidTestIdentity): String =
            spkiSha256(identity).toByteString().base64Url()
    }
}
