package app.palmpc.pairing

import java.math.BigInteger
import java.security.MessageDigest

/** Protocol §5.4. */
object SasCode {
    private const val PREFIX = "palmpc-sas-v1"
    private val FP = Regex("^[A-Za-z0-9_-]{43}$")
    private val DEVICE_ID = Regex("^[0-9a-f]{16}$")
    private val MODULUS = BigInteger.valueOf(1_000_000L)

    fun message(serverFp: String, deviceId: String, nonce: ByteArray): ByteArray {
        require(FP.matches(serverFp)) { "server_fp must be 43 base64url chars" }
        require(DEVICE_ID.matches(deviceId)) { "device_id must be 16 lowercase hex chars" }
        require(nonce.size == 32) { "nonce must be 32 bytes" }
        return PREFIX.toByteArray(Charsets.US_ASCII) +
            serverFp.toByteArray(Charsets.US_ASCII) +
            deviceId.toByteArray(Charsets.US_ASCII) +
            nonce
    }

    fun digest(serverFp: String, deviceId: String, nonce: ByteArray): ByteArray =
        MessageDigest.getInstance("SHA-256").digest(message(serverFp, deviceId, nonce))

    fun decimal6(digest: ByteArray): String {
        require(digest.size == 32) { "digest must be 32 bytes" }
        return BigInteger(1, digest).mod(MODULUS).toString().padStart(6, '0')
    }

    fun code(serverFp: String, deviceId: String, nonce: ByteArray): String =
        decimal6(digest(serverFp, deviceId, nonce))

    fun display(code: String): String {
        require(Regex("^[0-9]{6}$").matches(code)) { "SAS must be 6 digits" }
        return code.substring(0, 3) + " " + code.substring(3)
    }
}
