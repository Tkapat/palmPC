package app.palmpc

import app.palmpc.net.PalmNet
import app.palmpc.security.KeyMaterial
import app.palmpc.security.Pins
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * S-1 proof: the real OkHttp mTLS client reaches /v1/info and /v1/roots with a pinned server and
 * a registered client certificate, and fails closed for a wrong pin or an unpaired certificate.
 */
class PalmNetIntegrationTest {

    private val server = TestCertificates.newIdentity("palmd-test")
    private val paired = TestCertificates.newIdentity("paired-phone")
    private val unpaired = TestCertificates.newIdentity("unpaired-phone")
    private val otherServer = TestCertificates.newIdentity("impostor")

    private val routes = mapOf(
        "/v1/info" to
            """{"agent_id":"0123456789abcdef","agent_name":"fedora-test","proto":"0.1","time":1700000000}""",
        "/v1/roots" to
            """{"roots":[{"id":"home","name":"Home","writable":true,"free_bytes":1000,"total_bytes":2000}]}""",
    )

    private var running: TestTlsServer? = null

    @After
    fun tearDown() {
        running?.close()
    }

    @Test
    fun infoAndRootsSucceedWithCorrectPinAndPairedCertificate() {
        val port = start(trusted = setOf(TestTlsServer.spkiSha256(paired)))
        val net = netFor(paired)

        val info = net.getInfo(HOST, port, pinFor(server))
        assertTrue(info.contains("\"agent_name\":\"fedora-test\""))

        val roots = net.getRoots(HOST, port, pinFor(server))
        assertTrue(roots.contains("\"id\":\"home\""))
    }

    @Test
    fun wrongPinFailsBeforeAnyApiCall() {
        val port = start(trusted = setOf(TestTlsServer.spkiSha256(paired)))
        val net = netFor(paired)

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
    fun unpairedCertificateFailsTheHandshake() {
        val port = start(trusted = setOf(TestTlsServer.spkiSha256(paired)))
        val net = netFor(unpaired)

        val error = expectFailure { net.getInfo(HOST, port, pinFor(server)) }
        val text = generateSequence(error as Throwable?) { it.cause }
            .joinToString(" | ") { it.message.orEmpty() }
        assertFalse("test server was unreachable: $text", error is java.net.ConnectException)
        assertTrue(
            "server must have rejected the unpaired certificate, got: $text",
            running?.wasClientCertRejected() == true,
        )
    }

    private fun start(trusted: Set<ByteArray>): Int {
        val serverInstance = TestTlsServer(server, trusted, routes)
        running = serverInstance
        return serverInstance.port
    }

    private fun netFor(identity: TestIdentity): PalmNet =
        PalmNet { KeyMaterial(identity.keyPair.private, identity.certificate) }

    private fun pinFor(identity: TestIdentity): String =
        Pins.encode(TestTlsServer.spkiSha256(identity))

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
    }
}
