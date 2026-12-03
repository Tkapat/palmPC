package app.palmpc.security

import okio.ByteString.Companion.decodeBase64

/** Decodes a server pin exactly as the protocol defines it. */
object Pins {
    private val HEX_64 = Regex("^[0-9a-fA-F]{64}$")

    /**
     * Accepts base64url-no-pad (the wire format) and, for diagnostics/tests, the same 32 bytes
     * written as 64 hex chars. Anything that is not exactly 32 bytes is rejected.
     */
    fun decode(pin: String): ByteArray {
        val value = pin.trim()
        val bytes = when {
            HEX_64.matches(value) -> value.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
            else -> {
                val padded = value
                    .replace('-', '+')
                    .replace('_', '/')
                    .let { if (it.length % 4 == 0) it else it + "=".repeat(4 - it.length % 4) }
                padded.decodeBase64()?.toByteArray()
                    ?: throw IllegalArgumentException("pin is not base64url")
            }
        }
        require(bytes.size == 32) { "pin must be 32 bytes, got ${bytes.size}" }
        return bytes
    }

    fun encode(pin: ByteArray): String {
        require(pin.size == 32) { "pin must be 32 bytes" }
        return pin.toBase64UrlNoPad()
    }
}
