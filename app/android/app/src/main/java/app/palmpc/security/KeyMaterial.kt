package app.palmpc.security

import java.security.PrivateKey
import java.security.cert.X509Certificate

/**
 * The non-exportable device identity plus its self-signed certificate.
 *
 * The private key is only ever handed to the TLS stack. It is never serialised, logged or
 * sent over the React Native bridge.
 */
data class KeyMaterial(
    val privateKey: PrivateKey,
    val certificate: X509Certificate,
) {
    val chain: Array<X509Certificate>
        get() = arrayOf(certificate)

    fun spkiSha256(): ByteArray = Spki.digest(certificate.publicKey.encoded)

    /** base64url(SHA-256(SPKI DER)), no padding (protocol §3.1). */
    fun fingerprint(): String = Spki.fingerprint(certificate.publicKey.encoded)

    /** First 16 hex chars of SHA-256(SPKI DER) (protocol §3.1). */
    fun deviceId(): String = Spki.agentId(certificate.publicKey.encoded)
}

internal fun ByteArray.toHex(): String {
    val out = CharArray(size * 2)
    val digits = "0123456789abcdef"
    for (i in indices) {
        val v = this[i].toInt() and 0xff
        out[i * 2] = digits[v ushr 4]
        out[i * 2 + 1] = digits[v and 0x0f]
    }
    return String(out)
}
