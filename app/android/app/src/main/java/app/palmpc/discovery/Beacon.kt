package app.palmpc.discovery

import kotlin.math.abs

/** Protocol §6.1 canonical UDP beacon. */
data class Beacon(
    val agentId: String,
    val port: Int,
    val timestamp: Long,
)

object BeaconCodec {
    const val PORT = 47821
    const val MAX_BYTES = 256
    const val MAX_CLOCK_SKEW_SECONDS = 300L

    private val AGENT_ID = Regex("^[0-9a-f]{16}$")
    private val CANONICAL = Regex(
        """^\{"p":"palmpc","v":1,"id":"([0-9a-f]{16})","port":([1-9][0-9]{0,4}),"ts":(0|[1-9][0-9]*)\}$""",
    )

    fun encode(agentId: String, port: Int, timestamp: Long): ByteArray {
        require(AGENT_ID.matches(agentId)) { "agent_id must be 16 lowercase hex chars" }
        require(port in 1..65535) { "port out of range" }
        require(timestamp >= 0) { "timestamp must be non-negative" }
        val json = """{"p":"palmpc","v":1,"id":"$agentId","port":$port,"ts":$timestamp}"""
        return json.toByteArray(Charsets.UTF_8).also {
            require(it.size <= MAX_BYTES) { "beacon exceeds $MAX_BYTES bytes" }
        }
    }

    /** Returns null for any payload that is not canonical, in range, or fresh enough. */
    fun parse(payload: ByteArray, nowSeconds: Long): Beacon? {
        if (payload.isEmpty() || payload.size > MAX_BYTES) return null
        val text = String(payload, Charsets.UTF_8)
        val match = CANONICAL.matchEntire(text) ?: return null
        val agentId = match.groupValues[1]
        val port = match.groupValues[2].toIntOrNull() ?: return null
        if (port !in 1..65535) return null
        val timestamp = match.groupValues[3].toLongOrNull() ?: return null
        if (abs(timestamp - nowSeconds) > MAX_CLOCK_SKEW_SECONDS) return null
        return Beacon(agentId, port, timestamp)
    }
}
