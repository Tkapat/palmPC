package app.palmpc.security

import java.security.MessageDigest

/** Protocol §3.1: fingerprints are always derived from the SPKI DER, never the certificate. */
object Spki {
    fun digest(spkiDer: ByteArray): ByteArray =
        MessageDigest.getInstance("SHA-256").digest(spkiDer)

    fun fingerprint(spkiDer: ByteArray): String =
        digest(spkiDer).toBase64UrlNoPad()

    fun agentId(spkiDer: ByteArray): String =
        digest(spkiDer).toHex().take(16)
}
