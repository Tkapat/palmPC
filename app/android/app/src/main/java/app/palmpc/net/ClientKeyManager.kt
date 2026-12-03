package app.palmpc.net

import app.palmpc.security.KeyMaterial
import java.net.Socket
import java.security.Principal
import java.security.PrivateKey
import java.security.cert.X509Certificate
import javax.net.ssl.X509KeyManager

/** Presents the single Keystore-backed device certificate during the mTLS handshake. */
class ClientKeyManager(private val keyMaterial: KeyMaterial) : X509KeyManager {

    override fun getClientAliases(keyType: String?, issuers: Array<out Principal>?): Array<String> =
        arrayOf(ALIAS)

    override fun chooseClientAlias(
        keyType: Array<out String>?,
        issuers: Array<out Principal>?,
        socket: Socket?,
    ): String = ALIAS

    override fun getCertificateChain(alias: String?): Array<X509Certificate>? =
        if (alias == ALIAS) keyMaterial.chain else null

    override fun getPrivateKey(alias: String?): PrivateKey? =
        if (alias == ALIAS) keyMaterial.privateKey else null

    override fun getServerAliases(keyType: String?, issuers: Array<out Principal>?): Array<String>? =
        null

    override fun chooseServerAlias(
        keyType: String?,
        issuers: Array<out Principal>?,
        socket: Socket?,
    ): String? = null

    private companion object {
        const val ALIAS = "palmpc-device"
    }
}
