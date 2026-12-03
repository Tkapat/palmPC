package app.palmpc.pairing

import app.palmpc.security.Pins
import app.palmpc.vectors.VectorFiles
import java.security.MessageDigest
import okio.ByteString.Companion.toByteString
import org.junit.Assert.assertEquals
import org.junit.Test

class PairingVectorsTest {
    @Test
    fun proofsMatchProtocolVectors() {
        val cases = VectorFiles.json("pairing_hmac.json").getAsJsonArray("cases")
        check(cases.size() == 3)
        for (element in cases) {
            val case = element.asJsonObject
            val name = case["name"].asString
            val sec = VectorFiles.b64url(case["sec_b64url"].asString)
            val nonce = VectorFiles.b64(case["nonce_b64"].asString)
            val cert = VectorFiles.b64(case["cert_der_b64"].asString)

            assertEquals(name, case["sec_hex"].asString, VectorFiles.hex(sec))
            assertEquals(name, case["nonce_hex"].asString, VectorFiles.hex(nonce))
            assertEquals(
                name,
                case["cert_der_sha256_hex"].asString,
                VectorFiles.hex(MessageDigest.getInstance("SHA-256").digest(cert)),
            )
            assertEquals(
                name,
                case["hmac_message_hex"].asString,
                VectorFiles.hex(PairingProof.message(nonce, cert)),
            )
            val proof = PairingProof.proof(sec, nonce, cert)
            assertEquals(name, case["proof_b64"].asString, proof.toByteString().base64())
            assertEquals(name, case["proof_b64url"].asString, Pins.encode(proof))
        }
    }
}
