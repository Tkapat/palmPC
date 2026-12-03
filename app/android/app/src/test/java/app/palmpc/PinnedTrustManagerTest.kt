package app.palmpc

import app.palmpc.net.PinnedTrustManager
import java.security.cert.CertificateException
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class PinnedTrustManagerTest {

    private val server = TestCertificates.newIdentity("server")
    private val other = TestCertificates.newIdentity("other")

    @Test
    fun acceptsOnlyTheExactSpkiPin() {
        val trust = PinnedTrustManager(TestTlsServer.spkiSha256(server))
        trust.checkServerTrusted(arrayOf(server.certificate), "ECDHE_ECDSA")
    }

    @Test
    fun rejectsWrongPin() {
        val trust = PinnedTrustManager(TestTlsServer.spkiSha256(other))
        val error = assertThrows(CertificateException::class.java) {
            trust.checkServerTrusted(arrayOf(server.certificate), "ECDHE_ECDSA")
        }
        assert(error.message!!.contains("pin mismatch"))
    }

    @Test
    fun rejectsEmptyChain() {
        val trust = PinnedTrustManager(TestTlsServer.spkiSha256(server))
        assertThrows(CertificateException::class.java) {
            trust.checkServerTrusted(emptyArray(), "ECDHE_ECDSA")
        }
    }

    @Test
    fun pinEncodingRoundTrips() {
        val pin = TestTlsServer.spkiSha256(server)
        val encoded = app.palmpc.security.Pins.encode(pin)
        assertArrayEquals(pin, app.palmpc.security.Pins.decode(encoded))
    }
}
