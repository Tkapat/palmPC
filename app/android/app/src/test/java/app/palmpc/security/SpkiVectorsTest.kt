package app.palmpc.security

import app.palmpc.vectors.VectorFiles
import org.junit.Assert.assertEquals
import org.junit.Test

class SpkiVectorsTest {
    @Test
    fun fingerprintsMatchProtocolVectors() {
        val cases = VectorFiles.json("fingerprint.json").getAsJsonArray("cases")
        check(cases.size() == 4)
        for (element in cases) {
            val case = element.asJsonObject
            val name = case["name"].asString
            val spki = VectorFiles.b64(case["spki_der_b64"].asString)

            assertEquals(name, case["spki_der_sha256_hex"].asString, Spki.digest(spki).toHex())
            assertEquals(name, case["fp"].asString, Spki.fingerprint(spki))
            assertEquals(name, case["agent_id"].asString, Spki.agentId(spki))
            assertEquals(name, case["fp"].asString, Pins.encode(Spki.digest(spki)))
        }
    }
}
