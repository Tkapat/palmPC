package app.palmpc.pairing

import app.palmpc.PairingTestServer
import app.palmpc.TestCertificates
import app.palmpc.TestTlsServer
import app.palmpc.net.PalmNet
import app.palmpc.security.KeyMaterial
import app.palmpc.security.Pins
import com.google.gson.Gson
import java.util.Base64
import okio.ByteString.Companion.toByteString
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class PalmPairingIntegrationTest {

    private val server = TestCertificates.newIdentity("palmd-test")
    private val phone = TestCertificates.newIdentity("phone")
    private var running: PairingTestServer? = null

    @After
    fun tearDown() {
        running?.close()
    }

    @Test
    fun prepareAndCompleteSendAValidProofAndReturnThePinnedAgent() {
        val sec = ByteArray(32) { (it + 1).toByte() }
        val nonce = ByteArray(32) { (255 - it).toByte() }
        val response = """{"agent_id":"0c5f0f252720b93e","agent_name":"fedora","proto":"1"}"""
        val serverInstance = PairingTestServer(server, response).also { running = it }

        val key = KeyMaterial(phone.keyPair.private, phone.certificate)
        val net = PalmNet { key }
        val pairing = PalmPairing(net, random = { nonce.copyOf() })
        val fp = Pins.encode(TestTlsServer.spkiSha256(server))
        val exp = System.currentTimeMillis() / 1000 + 120
        val link =
            "palmpc://pair?v=1&ip=127.0.0.1&port=${serverInstance.port}" +
                "&fp=$fp&sec=${Pins.encode(sec)}&name=Fedora&exp=$exp"

        val prepared = Gson().fromJson(pairing.prepare(link, key), Map::class.java)
        assertEquals(SasCode.code(fp, key.deviceId(), nonce), prepared["sas"])
        assertEquals("Fedora", prepared["agent_name"])
        assertEquals(serverInstance.port.toLong(), (prepared["port"] as Number).toLong())

        val result = Gson().fromJson(pairing.complete("Pixel"), Map::class.java)
        assertEquals("0c5f0f252720b93e", result["agent_id"])
        assertEquals("fedora", result["agent_name"])
        assertEquals("1", result["proto"])
        assertEquals(fp, result["fp"])
        assertEquals("127.0.0.1", result["host"])
        assertEquals(47820L, (result["port"] as Number).toLong())

        val request = Gson().fromJson(serverInstance.awaitBody(), Map::class.java)
        assertEquals("Pixel", request["device_name"])
        val expectedProof = PairingProof.proof(sec, nonce, phone.certificate.encoded)
        assertEquals(expectedProof.toByteString().base64(), request["proof_b64"])
        assertEquals(
            nonce.toByteString().base64(),
            request["nonce_b64"],
        )
        assertArrayEquals(
            phone.certificate.encoded,
            Base64.getDecoder().decode(request["cert_der_b64"] as String),
        )
    }

    @Test
    fun completeWithoutPrepareIsRejected() {
        val key = KeyMaterial(phone.keyPair.private, phone.certificate)
        val pairing = PalmPairing(PalmNet { key })
        try {
            pairing.complete("Pixel")
            throw AssertionError("expected invalid_request")
        } catch (error: PalmPairingException) {
            assertEquals("invalid_request", error.code)
        }
    }
}
