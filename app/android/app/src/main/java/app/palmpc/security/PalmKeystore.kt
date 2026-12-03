package app.palmpc.security

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.cert.X509Certificate
import java.security.spec.ECGenParameterSpec
import java.util.Date
import javax.security.auth.x500.X500Principal

/**
 * Owns the single non-exportable device key in Android Keystore.
 *
 * Key material never leaves the Keystore. StrongBox is preferred; devices without it (or with a
 * full StrongBox) transparently fall back to the TEE-backed Keystore.
 */
class PalmKeystore(private val alias: String = DEFAULT_ALIAS) {

    private val keyStore: KeyStore =
        KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }

    @Synchronized
    fun ensureKey(): KeyMaterial {
        if (!keyStore.containsAlias(alias)) {
            generate(strongBox = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P)
        }
        return load()
    }

    @Synchronized
    fun load(): KeyMaterial {
        val certificate = keyStore.getCertificate(alias) as? X509Certificate
            ?: error("device certificate missing for alias '$alias'")
        val privateKey = keyStore.getKey(alias, null) as? PrivateKey
            ?: error("device private key missing for alias '$alias'")
        return KeyMaterial(privateKey, certificate)
    }

    private fun generate(strongBox: Boolean) {
        try {
            generateWith(strongBox)
        } catch (e: Exception) {
            val recoverable = e is StrongBoxUnavailableException ||
                (strongBox && e.javaClass.name.contains("StrongBox"))
            if (!recoverable) throw e
            generateWith(strongBox = false)
        }
    }

    private fun generateWith(strongBox: Boolean) {
        val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256, KeyProperties.DIGEST_NONE)
            .setCertificateSubject(X500Principal("CN=palmpc-device"))
            .setCertificateNotBefore(Date())
            .setCertificateNotAfter(
                Date(System.currentTimeMillis() + CERT_VALIDITY_MS),
            )
            .setUserAuthenticationRequired(false)
            .apply {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    setIsStrongBoxBacked(strongBox)
                }
            }
            .build()

        KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, ANDROID_KEYSTORE)
            .apply { initialize(spec) }
            .generateKeyPair()
    }

    companion object {
        const val ANDROID_KEYSTORE = "AndroidKeyStore"
        const val DEFAULT_ALIAS = "palmpc-device-key"
        private const val CERT_VALIDITY_MS = 10L * 365L * 24L * 3600L * 1000L
    }
}
