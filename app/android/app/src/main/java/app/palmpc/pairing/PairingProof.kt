package app.palmpc.pairing

import java.security.MessageDigest
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/** Protocol §5.3. Pure computation; the network flow lives in PalmPairing (S-2). */
object PairingProof {
    private val PREFIX = "palmpc-pair-v1".toByteArray(Charsets.US_ASCII)

    fun message(nonce: ByteArray, certDer: ByteArray): ByteArray {
        require(nonce.size == 32) { "nonce must be 32 bytes" }
        val certHash = MessageDigest.getInstance("SHA-256").digest(certDer)
        return PREFIX + nonce + certHash
    }

    fun proof(sec: ByteArray, nonce: ByteArray, certDer: ByteArray): ByteArray {
        require(sec.size == 32) { "sec must be 32 bytes" }
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(sec, "HmacSHA256"))
        return mac.doFinal(message(nonce, certDer))
    }
}
