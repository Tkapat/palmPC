package app.palmpc

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import app.palmpc.storage.FileIntents
import app.palmpc.storage.IncomingSources
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class IncomingSourcesInstrumentedTest {

    @After
    fun cleanup() {
        IncomingSources.setListener(null)
    }

    @Test
    fun copiesSharedUriIntoCache() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val body = "palmPC share intake"
        val source = File(context.cacheDir, "incoming-test-source.txt")
        source.writeText(body)
        val uri = FileIntents.uriFor(context, source)

        val latch = CountDownLatch(1)
        IncomingSources.setListener { latch.countDown() }
        IncomingSources.receive(context, listOf(uri), "share")

        assertTrue("no share event", latch.await(10, TimeUnit.SECONDS))

        val batches = JSONObject(IncomingSources.pending()).getJSONArray("batches")
        assertTrue(batches.length() >= 1)
        val batch = batches.getJSONObject(0)
        assertEquals("share", batch.getString("source"))
        val items = batch.getJSONArray("items")
        assertEquals(1, items.length())
        val item = items.getJSONObject(0)
        assertEquals(body.length.toLong(), item.getLong("size"))
        assertEquals("incoming-test-source.txt", item.getString("name"))

        val handleId = batch.getString("handleId")
        IncomingSources.discard(context, handleId)
        assertTrue(JSONObject(IncomingSources.pending()).getJSONArray("batches").length() == 0)
    }
}
