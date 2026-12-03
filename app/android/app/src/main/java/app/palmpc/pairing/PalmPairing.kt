package app.palmpc.pairing

import app.palmpc.net.PalmNet
import app.palmpc.security.KeyMaterial
import app.palmpc.security.Pins
import java.net.URI
import java.security.SecureRandom
import okhttp3.MediaType.Companion.toMediaType
import okio.ByteString.Companion.toByteString
import org.json.JSONObject

/** A pairing failure that carries a SPEC §5.5 error code across the bridge. */
class PalmPairingException(val code: String, message: String) : RuntimeException(message)

/** Parsed `palmpc://pair?...` QR link (SPEC §5.1). */
data class PairingLink(
    val host: String,
    val port: Int,
    val serverFp: String,
    val sec: ByteArray,
    val name: String,
    val exp: Long,
) {
    companion object {
        const val MAX_URI_BYTES = 1024
        private val FP = Regex("^[A-Za-z0-9_-]{43}$")

        fun parse(uri: String, nowSeconds: Long = System.currentTimeMillis() / 1000): PairingLink {
            val text = uri.trim()
            require(text.toByteArray(Charsets.UTF_8).size <= MAX_URI_BYTES) {
                "pairing link is too long"
            }
            val parsed = try {
                URI(text)
            } catch (error: Exception) {
                throw IllegalArgumentException("malformed pairing link", error)
            }
            require(parsed.scheme == "palmpc" && parsed.host == "pair") {
                "not a palmPC pairing link"
            }
            val query = parseQuery(parsed.rawQuery)
            require(query["v"] == "1") { "unsupported pairing link version" }
            val host = query["ip"]
                ?.trim()
                ?.removePrefix("[")
                ?.removeSuffix("]")
                ?.takeIf { it.isNotEmpty() }
                ?: throw IllegalArgumentException("pairing link has no ip")
            val port = query["port"]?.toIntOrNull()
                ?: throw IllegalArgumentException("pairing link has no port")
            require(port in 1..65535) { "pairing port is out of range" }
            val fp = query["fp"] ?: throw IllegalArgumentException("pairing link has no fp")
            require(FP.matches(fp)) { "pairing fp must be 43 base64url characters" }
            val sec = query["sec"] ?: throw IllegalArgumentException("pairing link has no sec")
            val exp = query["exp"]?.toLongOrNull()
                ?: throw IllegalArgumentException("pairing link has no exp")
            if (nowSeconds >= exp) {
                throw PalmPairingException("pairing_expired", "the pairing window has closed")
            }
            return PairingLink(
                host = host,
                port = port,
                serverFp = fp,
                sec = Pins.decode(sec),
                name = query["name"].orEmpty(),
                exp = exp,
            )
        }

        private fun parseQuery(raw: String?): Map<String, String> {
            if (raw.isNullOrEmpty()) {
                return emptyMap()
            }
            return raw.split('&').filter { it.isNotEmpty() }.associate { part ->
                val at = part.indexOf('=')
                if (at < 0) {
                    percentDecode(part) to ""
                } else {
                    percentDecode(part.substring(0, at)) to
                        percentDecode(part.substring(at + 1))
                }
            }
        }

        /** RFC 3986 percent-decoding: unlike form decoding, `+` stays a literal plus. */
        private fun percentDecode(value: String): String {
            val out = java.io.ByteArrayOutputStream(value.length)
            val bytes = value.toByteArray(Charsets.UTF_8)
            var index = 0
            while (index < bytes.size) {
                val byte = bytes[index].toInt() and 0xff
                if (byte == '%'.code && index + 2 < bytes.size) {
                    val high = Character.digit(bytes[index + 1].toInt(), 16)
                    val low = Character.digit(bytes[index + 2].toInt(), 16)
                    if (high >= 0 && low >= 0) {
                        out.write((high shl 4) or low)
                        index += 3
                        continue
                    }
                }
                out.write(byte)
                index += 1
            }
            return out.toByteArray().toString(Charsets.UTF_8)
        }
    }
}

/**
 * Phone side of SPEC §5. `prepare` never touches the network: it validates the QR, computes the
 * HMAC proof and the SAS so the UI can show the code immediately. `complete` sends the request and
 * blocks until the human approves on the laptop. `sec`, nonces and proofs stay in Kotlin.
 */
class PalmPairing(
    private val net: PalmNet,
    private val random: () -> ByteArray = { ByteArray(32).also { SecureRandom().nextBytes(it) } },
) {

    private class Pending(
        val link: PairingLink,
        val nonce: ByteArray,
        val certDer: ByteArray,
        val proof: ByteArray,
        val sas: String,
    )

    private var pending: Pending? = null

    @Synchronized
    fun prepare(qrUri: String, key: KeyMaterial): String {
        val link = PairingLink.parse(qrUri)
        val nonce = random().also { require(it.size == 32) { "nonce must be 32 bytes" } }
        val certDer = key.certificate.encoded
        val proof = PairingProof.proof(link.sec, nonce, certDer)
        val sas = SasCode.code(link.serverFp, key.deviceId(), nonce)
        link.sec.fill(0)
        pending = Pending(link, nonce, certDer, proof, sas)
        return JSONObject()
            .put("sas", sas)
            .put("sas_display", SasCode.display(sas))
            .put("server_fp", link.serverFp)
            .put("host", link.host)
            .put("port", link.port)
            .put("agent_name", link.name)
            .toString()
    }

    @Synchronized
    fun complete(deviceName: String): String {
        val session = pending
            ?: throw PalmPairingException("invalid_request", "no pairing is in progress")
        pending = null
        try {
            val name = deviceName.trim()
            require(name.toByteArray(Charsets.UTF_8).size in 1..64) {
                "device name must be 1..64 UTF-8 bytes"
            }
            val body = JSONObject()
                .put("device_name", name)
                .put("cert_der_b64", session.certDer.toByteString().base64())
                .put("nonce_b64", session.nonce.toByteString().base64())
                .put("proof_b64", session.proof.toByteString().base64())
                .toString()
            val response = net.execute(
                host = session.link.host,
                port = session.link.port,
                pin = session.link.serverFp,
                method = "POST",
                path = "/v1/pair",
                body = body.toByteArray(Charsets.UTF_8),
                contentType = JSON,
                client = net.pairingClient(session.link.serverFp),
            )
            val json = JSONObject(response.body.toString(Charsets.UTF_8))
            val agentId = json.optString("agent_id")
            require(AGENT_ID.matches(agentId)) { "agent returned an invalid agent_id" }
            val proto = json.optString("proto")
            require(proto == "1") { "unsupported agent protocol: $proto" }
            return JSONObject()
                .put("agent_id", agentId)
                .put("agent_name", json.optString("agent_name"))
                .put("proto", proto)
                .put("fp", session.link.serverFp)
                .put("host", session.link.host)
                .put("port", MAIN_PORT)
                .toString()
        } finally {
            session.nonce.fill(0)
            session.proof.fill(0)
        }
    }

    private companion object {
        /** The pairing listener closes after the window; the agent always serves the API here. */
        const val MAIN_PORT = 47820
        val JSON = "application/json; charset=utf-8".toMediaType()
        val AGENT_ID = Regex("^[0-9a-f]{16}$")
    }
}
