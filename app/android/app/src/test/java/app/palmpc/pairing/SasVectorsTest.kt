package app.palmpc.pairing

import app.palmpc.vectors.VectorFiles
import java.math.BigInteger
import org.junit.Assert.assertEquals
import org.junit.Test

class SasVectorsTest {
    @Test
    fun codesMatchProtocolVectors() {
        val cases = VectorFiles.json("sas.json").getAsJsonArray("cases")
        check(cases.size() == 3)
        for (element in cases) {
            val case = element.asJsonObject
            val name = case["name"].asString
            val serverFp = case["server_fp"].asString
            val deviceId = case["device_id"].asString
            val nonce = VectorFiles.b64(case["nonce_b64"].asString)

            assertEquals(
                name,
                case["sas_message_hex"].asString,
                VectorFiles.hex(SasCode.message(serverFp, deviceId, nonce)),
            )
            val digest = SasCode.digest(serverFp, deviceId, nonce)
            assertEquals(name, case["sas_digest_hex"].asString, VectorFiles.hex(digest))
            assertEquals(
                name,
                case["digest_as_bigint_mod_1000000"].asInt,
                BigInteger(1, digest).mod(BigInteger.valueOf(1_000_000L)).toInt(),
            )
            val code = SasCode.code(serverFp, deviceId, nonce)
            assertEquals(name, case["code"].asString, code)
            assertEquals(name, case["code_display"].asString, SasCode.display(code))
        }
    }
}
