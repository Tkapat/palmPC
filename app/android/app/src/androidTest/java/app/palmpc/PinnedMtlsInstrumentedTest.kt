package app.palmpc

import androidx.test.ext.junit.runners.AndroidJUnit4
import app.palmpc.net.PalmNet
import app.palmpc.security.KeyMaterial
import app.palmpc.security.PalmKeystore
import app.palmpc.security.Pins
import java.security.KeyStore
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

/**
 * On-device S-1 acceptance:
 *  - the Android Keystore key is generated and used as the mTLS client certificate;
 *  - GET /v1/info and /v1/roots succeed against a pinned server that trusts that certificate;
 *  - a wrong server pin fails;
 *  - an unpaired client certificate fails.
 *
 * Run with: npm run android:instrumented
 */
@RunWith(AndroidJUnit4::class)
class PinnedMtlsInstrumentedTest {

    private val server = AndroidTestCertificates.newIdentity("palmd-instrumented")
    private val paired = AndroidTestCertificates.newIdentity("paired-fallback")
    private val unpaired = AndroidTestCertificates.newIdentity("unpaired")
    private val otherServer = AndroidTestCertificates.newIdentity("impostor")

    private val routes = mapOf(
        "/v1/info" to
            """{"agent_id":"0123456789abcdef","agent_name":"fedora-test","proto":"0.1","time":1700000000}""",
        "/v1/roots" to
            """{"roots":[{"id":"home","name":"Home","writable":true,"free_bytes":1000,"total_bytes":2000}]}""",
    )

    private var running: AndroidTestTlsServer? = null
    private var alias: String? = null

    @After
    fun tearDown() {
        running?.close()
        alias?.let { runCatching { keystore.deleteEntry(it) } }
    }

    @Test
    fun keystoreKeySucceedsAgainstPinnedMtlsServer() {
        val deviceKey = newKeystoreKey()
        val port = start(trusted = setOf(spki(deviceKey.certificate.publicKey.encoded)))
        val net = PalmNet { deviceKey }

        val info = net.getInfo(HOST, port, pinFor(server))
        assertTrue(info.contains("\"agent_name\":\"fedora-test\""))

        val roots = net.getRoots(HOST, port, pinFor(server))
        assertTrue(roots.contains("\"id\":\"home\""))
    }

    @Test
    fun wrongPinFails() {
        val deviceKey = newKeystoreKey()
        val port = start(trusted = setOf(spki(deviceKey.certificate.publicKey.encoded)))
        val net = PalmNet { deviceKey }

        val error = expectFailure { net.getInfo(HOST, port, pinFor(otherServer)) }
        val text = generateSequence(error as Throwable?) { it.cause }
            .joinToString(" | ") { it.message.orEmpty() }
        assertFalse("test server was unreachable: $text", error is java.net.ConnectException)
        assertTrue(
            "wrong pin must fail with a certificate/pin error, got: $text",
            text.contains("pin", ignoreCase = true) ||
                text.contains("certificate", ignoreCase = true),
        )
    }

    @Test
    fun unpairedCertificateFailsHandshake() {
        val deviceKey = newKeystoreKey()
        val port = start(trusted = setOf(spki(deviceKey.certificate.publicKey.encoded)))
        val rogue = KeyMaterial(unpaired.keyPair.private, unpaired.certificate)
        val net = PalmNet { rogue }

        val error = expectFailure { net.getInfo(HOST, port, pinFor(server)) }
        val text = generateSequence(error as Throwable?) { it.cause }
            .joinToString(" | ") { it.message.orEmpty() }
        assertFalse("test server was unreachable: $text", error is java.net.ConnectException)
        assertTrue(
            "server must have rejected the unpaired certificate, got: $text",
            running?.wasClientCertRejected() == true,
        )
    }

    private fun newKeystoreKey(): KeyMaterial {
        val testAlias = "palmpc-test-${System.nanoTime()}"
        alias = testAlias
        return PalmKeystore(testAlias).ensureKey()
    }

    private fun start(trusted: Set<ByteArray>): Int {
        val serverInstance = AndroidTestTlsServer(server, trusted, routes)
        running = serverInstance
        return serverInstance.port
    }

    private fun pinFor(identity: AndroidTestIdentity): String =
        Pins.encode(AndroidTestTlsServer.spkiSha256(identity))

    private fun spki(encodedPublicKey: ByteArray): ByteArray =
        java.security.MessageDigest.getInstance("SHA-256").digest(encodedPublicKey)

    private fun expectFailure(block: () -> Unit): Throwable {
        try {
            block()
            fail("expected the request to fail, but it succeeded")
        } catch (e: Throwable) {
            return e
        }
        throw AssertionError("unreachable")
    }

    private companion object {
        const val HOST = "127.0.0.1"
        val keystore: KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    }
}
