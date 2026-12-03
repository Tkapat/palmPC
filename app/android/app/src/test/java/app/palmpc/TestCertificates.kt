package app.palmpc

import java.math.BigInteger
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.SecureRandom
import java.security.Security
import java.security.cert.X509Certificate
import java.time.Instant
import java.util.Date
import org.bouncycastle.asn1.x500.X500Name
import org.bouncycastle.cert.jcajce.JcaX509CertificateConverter
import org.bouncycastle.cert.jcajce.JcaX509v3CertificateBuilder
import org.bouncycastle.jce.provider.BouncyCastleProvider
import org.bouncycastle.operator.jcajce.JcaContentSignerBuilder

data class TestIdentity(
    val keyPair: KeyPair,
    val certificate: X509Certificate,
)

object TestCertificates {
    init {
        if (Security.getProvider(BouncyCastleProvider.PROVIDER_NAME) == null) {
            Security.addProvider(BouncyCastleProvider())
        }
    }

    fun newIdentity(commonName: String): TestIdentity {
        val keyPair = KeyPairGenerator.getInstance("EC").apply {
            initialize(256, SecureRandom())
        }.generateKeyPair()

        val subject = X500Name("CN=$commonName")
        val now = Instant.now()
        val builder = JcaX509v3CertificateBuilder(
            subject,
            BigInteger(64, SecureRandom()),
            Date.from(now.minusSeconds(60)),
            Date.from(now.plusSeconds(3600)),
            subject,
            keyPair.public,
        )
        val signer = JcaContentSignerBuilder("SHA256withECDSA")
            .build(keyPair.private)
        val certificate = JcaX509CertificateConverter()
            .getCertificate(builder.build(signer))
        return TestIdentity(keyPair, certificate)
    }
}
