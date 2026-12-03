package app.palmpc.transfer

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TransferLogicTest {

    private fun item(
        state: ItemState,
        size: Long = 100L,
        done: Long = 0L,
        isDir: Boolean = false,
    ) = TransferEntity(
        id = TransferLogic.newId(),
        batchId = "batch",
        srcRef = "/src/a",
        name = "a",
        isDirMarker = isDir,
        size = size,
        dstRoot = "home",
        dstPath = "a",
        state = state,
        bytesDone = done,
        updatedAt = 0L,
    )

    @Test
    fun `batch state is running while any item is active`() {
        assertEquals(
            BatchState.RUNNING,
            TransferLogic.deriveBatchState(listOf(ItemState.DONE, ItemState.RUNNING, ItemState.QUEUED)),
        )
        assertEquals(
            BatchState.RUNNING,
            TransferLogic.deriveBatchState(listOf(ItemState.DONE, ItemState.NEEDS_DECISION)),
        )
        assertEquals(
            BatchState.RUNNING,
            TransferLogic.deriveBatchState(listOf(ItemState.WAITING_FOR_LAPTOP)),
        )
    }

    @Test
    fun `batch state is paused when nothing is active but something is paused`() {
        assertEquals(
            BatchState.PAUSED,
            TransferLogic.deriveBatchState(listOf(ItemState.DONE, ItemState.PAUSED)),
        )
    }

    @Test
    fun `all success is done`() {
        assertEquals(
            BatchState.DONE,
            TransferLogic.deriveBatchState(listOf(ItemState.DONE, ItemState.DONE_SOURCE_KEPT)),
        )
    }

    @Test
    fun `cancel dominates partial success`() {
        assertEquals(
            BatchState.CANCELLED,
            TransferLogic.deriveBatchState(listOf(ItemState.DONE, ItemState.CANCELLED)),
        )
    }

    @Test
    fun `failures split into done-with-errors or failed`() {
        assertEquals(
            BatchState.DONE_WITH_ERRORS,
            TransferLogic.deriveBatchState(listOf(ItemState.DONE, ItemState.FAILED)),
        )
        assertEquals(
            BatchState.FAILED,
            TransferLogic.deriveBatchState(listOf(ItemState.FAILED, ItemState.FAILED)),
        )
    }

    @Test
    fun `counters ignore directory markers and clamp progress`() {
        val counters = TransferLogic.counters(
            listOf(
                item(ItemState.DONE, size = 100, done = 100),
                item(ItemState.RUNNING, size = 50, done = 120),
                item(ItemState.DONE, isDir = true),
                item(ItemState.FAILED, size = 10, done = 3),
            ),
        )
        assertEquals(4, counters.filesTotal)
        assertEquals(2, counters.filesDone)
        assertEquals(1, counters.failedCount)
        assertEquals(160, counters.bytesTotal)
        assertEquals(153, counters.bytesDone)
    }

    @Test
    fun `speed ewma smooths a spike`() {
        val first = TransferLogic.nextSpeed(0, 0, 1_000, 1_000, 2_000)
        assertEquals(1_000, first)
        val second = TransferLogic.nextSpeed(first, 1_000, 2_000, 11_000, 3_000)
        assertEquals(2_800, second)
        assertEquals(500, TransferLogic.nextSpeed(500, 10, 1_000, 5, 1_500))
        assertEquals(500, TransferLogic.nextSpeed(500, 10, 1_000, 15, 1_000))
    }

    @Test
    fun `eta is unknown without speed or remaining bytes`() {
        assertEquals(10, TransferLogic.etaSec(100, 0, 1000))
        assertEquals(-1, TransferLogic.etaSec(0, 0, 1000))
        assertEquals(-1, TransferLogic.etaSec(100, 1000, 1000))
    }

    @Test
    fun `server conflict maps ask and skip to reject`() {
        assertEquals("rename", TransferLogic.serverConflict(ConflictMode.RENAME))
        assertEquals("overwrite", TransferLogic.serverConflict(ConflictMode.OVERWRITE))
        assertEquals("reject", TransferLogic.serverConflict(ConflictMode.SKIP))
        assertEquals("reject", TransferLogic.serverConflict(ConflictMode.ASK))
    }

    @Test
    fun `join path keeps a single separator`() {
        assertEquals("a/b", TransferLogic.joinPath("a", "b"))
        assertEquals("a/b", TransferLogic.joinPath("a/", "b"))
        assertEquals("b", TransferLogic.joinPath("", "b"))
    }

    @Test
    fun `spec parses a phone upload batch`() {
        val spec = TransferLogic.parseSpec(
            JSONObject(
                """
                {
                  "kind":"copy",
                  "direction":"phone_to_laptop",
                  "items":[{"path":"/sdcard/a.txt","name":"a.txt","isDir":false,"size":12}],
                  "dest":{"root":"home","path":"Docs"},
                  "conflict":"rename",
                  "source":"ui"
                }
                """.trimIndent(),
            ),
        )
        assertEquals(BatchKind.COPY, spec.kind)
        assertEquals(Direction.PHONE_TO_LAPTOP, spec.direction)
        assertEquals("home", spec.destRoot)
        assertEquals("Docs", spec.destPath)
        assertEquals(1, spec.items.size)
        assertEquals("/sdcard/a.txt", spec.items[0].srcRef)
        assertNull(spec.items[0].srcRoot)
    }

    @Test
    fun `spec merges a create-folder target and normalises file uris`() {
        val spec = TransferLogic.parseSpec(
            JSONObject(
                """
                {
                  "kind":"move",
                  "direction":"laptop_to_phone",
                  "items":[{"root":"home","path":"Docs/a.txt","name":"a.txt","isDir":false}],
                  "dest":{"path":"/sdcard/Download","createFolder":"Trip"},
                  "conflict":"ask",
                  "source":"share"
                }
                """.trimIndent(),
            ),
        )
        assertEquals("/sdcard/Download/Trip", spec.destPath)
        assertEquals(ConflictMode.ASK, spec.conflict)
        assertEquals(BatchSource.SHARE, spec.source)
        assertEquals("home", spec.items[0].srcRoot)
    }

    @Test
    fun `spec accepts share cache uris as paths`() {
        val spec = TransferLogic.parseSpec(
            JSONObject(
                """
                {
                  "kind":"copy",
                  "direction":"phone_to_laptop",
                  "items":[{"uri":"file:///data/cache/incoming/b1/1.jpg","name":"1.jpg"}],
                  "dest":{"root":"home","path":""},
                  "conflict":"rename",
                  "source":"drop"
                }
                """.trimIndent(),
            ),
        )
        assertEquals("/data/cache/incoming/b1/1.jpg", spec.items[0].srcRef)
        assertEquals(BatchSource.DROP, spec.source)
    }

    @Test
    fun `laptop batches need a source root`() {
        val error = runCatching {
            TransferLogic.parseSpec(
                JSONObject(
                    """
                    {"kind":"copy","direction":"laptop_to_phone",
                     "items":[{"path":"a.txt","name":"a.txt"}],
                     "dest":{"path":"/sdcard/Download"},"conflict":"rename","source":"ui"}
                    """.trimIndent(),
                ),
            )
        }.exceptionOrNull()
        assertTrue(error is IllegalArgumentException)
    }

    @Test
    fun `empty batch is rejected`() {
        val error = runCatching {
            TransferLogic.parseSpec(
                JSONObject(
                    """
                    {"kind":"copy","direction":"phone_to_laptop","items":[],
                     "dest":{"root":"home","path":""},"conflict":"rename","source":"ui"}
                    """.trimIndent(),
                ),
            )
        }.exceptionOrNull()
        assertTrue(error is IllegalArgumentException)
    }
}
