package app.palmpc.pairing

import app.palmpc.security.Pins
import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test

class PairingLinkTest {

    private val fp = "A".repeat(43)
    private val sec = Pins.encode(ByteArray(32) { it.toByte() })

    private fun link(
        name: String = "Fedora",
        ip: String = "10.0.0.2",
        exp: Long = 2_000_000_000L,
    ): String =
        "palmpc://pair?v=1&ip=$ip&port=47822&fp=$fp&sec=$sec&name=$name&exp=$exp"

    @Test
    fun parsesAValidLink() {
        val parsed = PairingLink.parse(link(), nowSeconds = 1_900_000_000L)
        assertEquals("10.0.0.2", parsed.host)
        assertEquals(47822, parsed.port)
        assertEquals(fp, parsed.serverFp)
        assertEquals("Fedora", parsed.name)
        assertEquals(2_000_000_000L, parsed.exp)
        assertEquals(32, parsed.sec.size)
    }

    @Test
    fun percentDecodesUtf8NamesAndKeepsLiteralPlus() {
        val utf8 = PairingLink.parse(link(name = "Fed%C3%BCr%20Laptop"), nowSeconds = 1_900_000_000L)
        assertEquals("Fedür Laptop", utf8.name)
        val plus = PairingLink.parse(link(name = "My+PC"), nowSeconds = 1_900_000_000L)
        assertEquals("My+PC", plus.name)
    }

    @Test
    fun stripsBracketsFromIpv6Literals() {
        val parsed = PairingLink.parse(link(ip = "%5B::1%5D"), nowSeconds = 1_900_000_000L)
        assertEquals("::1", parsed.host)
    }

    @Test
    fun rejectsAnExpiredWindow() {
        try {
            PairingLink.parse(link(exp = 1_000L), nowSeconds = 2_000L)
            fail("expected pairing_expired")
        } catch (error: PalmPairingException) {
            assertEquals("pairing_expired", error.code)
        }
    }

    @Test
    fun rejectsNonPalmLinks() {
        expectInvalid("https://example.com/pair?v=1")
    }

    @Test
    fun rejectsMissingPin() {
        expectInvalid("palmpc://pair?v=1&ip=10.0.0.2&port=47822&sec=$sec&exp=2000000000")
    }

    @Test
    fun rejectsShortPin() {
        expectInvalid(
            "palmpc://pair?v=1&ip=10.0.0.2&port=47822&fp=short&sec=$sec&exp=2000000000",
        )
    }

    @Test
    fun rejectsOversizedLinks() {
        expectInvalid(link(name = "x".repeat(1100)))
    }

    private fun expectInvalid(uri: String) {
        try {
            PairingLink.parse(uri, nowSeconds = 1_900_000_000L)
            fail("expected invalid_request")
        } catch (error: IllegalArgumentException) {
            // expected
        }
    }
}
