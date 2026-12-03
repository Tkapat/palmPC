package app.palmpc.vectors

import app.palmpc.security.Pins
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import java.io.File
import okio.ByteString.Companion.decodeBase64
import okio.ByteString.Companion.toByteString

/** Reads the normative vectors from protocol/vectors without copying them into app/. */
object VectorFiles {
    private val dir: File by lazy { locate() }

    fun json(name: String): JsonObject =
        JsonParser.parseString(File(dir, name).readText()).asJsonObject

    fun b64(value: String): ByteArray =
        value.decodeBase64()?.toByteArray()
            ?: error("not standard base64: $value")

    fun b64url(value: String): ByteArray = Pins.decode(value)

    fun hex(value: String): ByteArray {
        require(value.length % 2 == 0) { "odd hex length" }
        return ByteArray(value.length / 2) { i ->
            value.substring(i * 2, i * 2 + 2).toInt(16).toByte()
        }
    }

    fun hex(bytes: ByteArray): String = bytes.toByteString().hex()

    private fun locate(): File {
        var current: File? = File(System.getProperty("user.dir")).absoluteFile
        repeat(8) {
            val candidate = File(current, "protocol/vectors")
            if (File(candidate, "README.md").isFile) return candidate
            current = current?.parentFile
        }
        error("protocol/vectors not found above ${System.getProperty("user.dir")}")
    }
}
