package app.palmpc.discovery

import app.palmpc.vectors.VectorFiles
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class BeaconVectorsTest {
    @Test
    fun canonicalBytesMatchProtocolVectors() {
        val cases = VectorFiles.json("beacon.json").getAsJsonArray("cases")
        check(cases.size() == 3)
        for (element in cases) {
            val case = element.asJsonObject
            val name = case["name"].asString
            val fields = case["fields"].asJsonObject
            val agentId = fields["id"].asString
            val port = fields["port"].asInt
            val ts = fields["ts"].asLong

            val bytes = BeaconCodec.encode(agentId, port, ts)
            assertEquals(name, case["beacon_json"].asString, String(bytes, Charsets.UTF_8))
            assertEquals(name, case["beacon_utf8_hex"].asString, VectorFiles.hex(bytes))
            assertEquals(name, case["byte_length"].asInt, bytes.size)

            val parsed = BeaconCodec.parse(bytes, ts)
            assertNotNull(name, parsed)
            assertEquals(name, Beacon(agentId, port, ts), parsed)
        }
    }

    @Test
    fun malformedAndStaleBeaconsAreRejected() {
        val valid = BeaconCodec.encode("0c5f0f252720b93e", 47820, 1_764_547_200L)
        assertNull(BeaconCodec.parse(valid, 1_764_547_200L + 301))
        assertNull(BeaconCodec.parse(valid, 1_764_547_200L - 301))
        assertNotNull(BeaconCodec.parse(valid, 1_764_547_200L + 300))

        fun reject(text: String) {
            assertNull(text, BeaconCodec.parse(text.toByteArray(Charsets.UTF_8), 1_764_547_200L))
        }
        reject("""{"p":"palmpc","v":2,"id":"0c5f0f252720b93e","port":47820,"ts":1764547200}""")
        reject("""{"p":"palmpc","v":1,"id":"0C5F0F252720B93E","port":47820,"ts":1764547200}""")
        reject("""{"p":"palmpc","v":1,"id":"0c5f0f252720b93e","port":047820,"ts":1764547200}""")
        reject("""{"p":"palmpc","v":1,"id":"0c5f0f252720b93e","port":0,"ts":1764547200}""")
        reject("""{"p":"palmpc","v":1,"id":"0c5f0f252720b93e","port":65536,"ts":1764547200}""")
        reject("""{"p":"palmpc","v":1,"id":"0c5f0f252720b93e","port":47820,"ts":01764547200}""")
        reject("""{"p":"palmpc","v":1,"id":"0c5f0f252720b93e","port":47820,"ts":1764547200}
""")
        reject("""{"v":1,"p":"palmpc","id":"0c5f0f252720b93e","port":47820,"ts":1764547200}""")
        reject("""{"p":"palmpc","v":1,"id":"0c5f0f252720b93e","port":47820,"ts":1764547200} """)
    }
}
