package app.palmpc.net

import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.X509TrustManager

/**
 * The only server trust manager palmPC allows.
 *
 * The server certificate is self-signed, so PKI path validation is intentionally replaced by an
 * exact SPKI pin comparison. There is deliberately no "trust all" branch, not even in debug.
 */
class PinnedTrustManager(private val pin: ByteArray) : X509TrustManager {

    init {
        require(pin.size == 32) { "pin must be a SHA-256 digest" }
    }

    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        val leaf = chain?.firstOrNull() ?: throw CertificateException("empty certificate chain")
        val actual = MessageDigest.getInstance("SHA-256").digest(leaf.publicKey.encoded)
        if (!MessageDigest.isEqual(actual, pin)) {
            throw CertificateException("server SPKI pin mismatch")
        }
    }

    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        throw CertificateException("client trust is not handled by the phone")
    }

    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
}
