package app.palmpc

import androidx.test.ext.junit.runners.AndroidJUnit4
import app.palmpc.security.PalmKeystore
import app.palmpc.security.Spki
import java.io.ByteArrayInputStream
import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.security.interfaces.ECPublicKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class KeystoreIdentityInstrumentedTest {
    @Test
    fun keystoreCertificateIsP256AndFingerprintUsesSpkiDer() {
        val alias = "palmpc-test-identity-${System.nanoTime()}"
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        try {
            val material = PalmKeystore(alias).ensureKey()
            val cert = material.certificate

            assertEquals("EC", cert.publicKey.algorithm)
            val ec = cert.publicKey as ECPublicKey
            assertEquals(256, ec.params.curve.field.fieldSize)

            val parsed = CertificateFactory.getInstance("X.509")
                .generateCertificate(ByteArrayInputStream(cert.encoded)) as X509Certificate
            assertTrue("certificate must be X.509 DER", parsed.encoded.contentEquals(cert.encoded))

            val spki = cert.publicKey.encoded
            assertTrue(material.spkiSha256().contentEquals(Spki.digest(spki)))
            assertEquals(Spki.fingerprint(spki), material.fingerprint())
            assertEquals(Spki.agentId(spki), material.deviceId())
            assertEquals(43, material.fingerprint().length)
            assertEquals(16, material.deviceId().length)
            assertTrue(material.fingerprint().matches(Regex("^[A-Za-z0-9_-]{43}$")))
            assertTrue(material.deviceId().matches(Regex("^[0-9a-f]{16}$")))
        } finally {
            if (keyStore.containsAlias(alias)) keyStore.deleteEntry(alias)
        }
    }
}
