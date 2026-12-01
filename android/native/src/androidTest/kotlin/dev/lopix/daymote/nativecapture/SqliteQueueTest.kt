package dev.lopix.daymote.nativecapture

import android.database.sqlite.SQLiteDatabase
import androidx.test.platform.app.InstrumentationRegistry
import dev.lopix.daymote.core.CaptureDraft
import dev.lopix.daymote.core.CaptureMethod
import dev.lopix.daymote.core.CaptureSource
import dev.lopix.daymote.core.InitialReview
import java.time.Instant
import java.util.UUID
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SqliteQueueTest {
    private val context get() = InstrumentationRegistry.getInstrumentation().targetContext
    private val time = Instant.parse("2026-11-29T09:10:01.123456Z")
    private val payload = CaptureDraft(UUID.randomUUID(), time)
        .dictation(CaptureSource.WEAR, listOf("  Original 💡\n", "second segment"), "Reviewed")

    @Test
    fun reopensWithExactPayloadAndKeepsOwnersSeparate() = withDatabase { open ->
        val ownerId = "a".repeat(32)
        val token = "dm1.$ownerId.capture.${"b".repeat(32)}.${"x".repeat(43)}"
        val originalOwner = DeviceConnection("https://example.test/api/v1/", token, false)
        val differentOwner = DeviceConnection("https://example.test/api/v1", token.replace(ownerId, "c".repeat(32)), false)
        val replacement = token.substringBeforeLast('.') + "." + "y".repeat(43)
        val restoredOwner = DeviceConnection("https://EXAMPLE.test/api/v1", replacement, false)
        val otherServer = DeviceConnection("https://elsewhere.test/api/v1", token, false)
        open().use { queue ->
            queue.enqueue(originalOwner.scope, payload)
            queue.enqueue(originalOwner.scope, payload)
            assertThrows(IllegalStateException::class.java) {
                queue.enqueue(originalOwner.scope, payload.copy(initialReview = InitialReview(text = "Different")))
            }
        }
        open().use { reopened ->
            assertEquals(listOf(QueuedCapture(payload)), reopened.snapshot(restoredOwner.scope).pending)
            assertEquals(QueueSnapshot(), reopened.snapshot(differentOwner.scope))
            assertEquals(QueueSnapshot(), reopened.snapshot(otherServer.scope))
            reopened.discard(differentOwner.scope, listOf(payload.id))
            assertEquals(payload, reopened.snapshot(originalOwner.scope).pending.single().payload)
            assertEquals(listOf("  Original 💡\n", "second segment"), reopened.snapshot(originalOwner.scope).pending.single().payload.transcriptSegments)
        }
    }

    @Test
    fun failuresAndAcknowledgementsAreDurableAndDiscardDoesNotAcknowledge() = withDatabase { open ->
        val other = payload.copy(id = UUID.randomUUID())
        open().use { queue ->
            queue.enqueue("owner", payload)
            queue.enqueue("owner", other)
            queue.fail("owner", payload.id, QueueFailure.AUTH)
        }
        open().use { queue ->
            assertEquals(QueueFailure.AUTH, queue.snapshot("owner").pending.first().failure)
            queue.clearAuth("owner")
            assertNull(queue.snapshot("owner").pending.first().failure)
            queue.acknowledge("owner", payload.id)
            queue.discard("owner", listOf(other.id))
        }
        open().use { queue ->
            assertTrue(queue.snapshot("owner").pending.isEmpty())
            assertEquals(payload.id, queue.snapshot("owner").lastSynced)
        }
    }

    @Test
    fun versionOneRowsConvertInPlaceAndUnreadableRowsAreQuarantined() = withNamedDatabase { open, name ->
        val text = UUID.fromString("5f0a8c43-2d4f-4b0e-9a51-0f6f1c2d3e03")
        val voice = UUID.fromString("5f0a8c43-2d4f-4b0e-9a51-0f6f1c2d3e02")
        val foreign = UUID.randomUUID()
        val broken = UUID.randomUUID().toString()
        val textBody = """{"id":"$text","raw_text":"Wear typed İ\r\n","captured_at":"2026-11-29T08:30:00Z","source":"wear","input_type":"text"}"""
        val voiceBody = """{"id":"$voice","raw_text":"First round transcript","captured_at":"2026-11-29T08:20:00.000001Z","source":"android","input_type":"voice","text":"Reviewed display 💡"}"""
        val foreignBody = """{"id":"$foreign","raw_text":"Foreign","captured_at":"2026-11-29T08:00:00Z","source":"wear","input_type":"text"}"""
        val brokenBody = """{"id":"$broken","captured_at":"2026-11-29T08:40:00Z","source":"wear","input_type":"text"}"""
        SQLiteDatabase.openOrCreateDatabase(context.getDatabasePath(name).apply { parentFile?.mkdirs() }, null).use { db ->
            db.execSQL("CREATE TABLE pending (scope TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, failure TEXT, PRIMARY KEY (scope, id))")
            db.execSQL("CREATE TABLE acknowledgement (scope TEXT PRIMARY KEY NOT NULL, id TEXT NOT NULL)")
            for ((scope, id, body, failure) in listOf(
                listOf("owner", text.toString(), textBody, null), listOf("owner", voice.toString(), voiceBody, QueueFailure.AUTH.name),
                listOf("owner", broken, brokenBody, null), listOf("foreign", foreign.toString(), foreignBody, null),
            )) {
                db.execSQL("INSERT INTO pending VALUES (?, ?, ?, ?)", arrayOf(scope, id, body, failure))
            }
            db.execSQL("INSERT INTO acknowledgement VALUES ('owner', ?)", arrayOf(UUID.randomUUID().toString()))
            db.version = 1
        }
        open().use { queue ->
            val pending = queue.snapshot("owner").pending
            assertEquals(listOf(text, voice), pending.map { it.payload.id })
            val (typed, spoken) = pending.map(QueuedCapture::payload)
            assertEquals(Triple(CaptureMethod.TEXT, CaptureSource.WEAR, "Wear typed İ\r\n"), Triple(typed.captureMethod, typed.source, typed.originalText))
            assertNull(typed.initialReview)
            assertEquals(Instant.parse("2026-11-29T08:30:00Z"), typed.capturedAt)
            assertEquals("First round transcript", spoken.originalTranscript)
            assertEquals(InitialReview(text = "Reviewed display 💡"), spoken.initialReview)
            assertEquals(listOf(null, QueueFailure.AUTH), pending.map(QueuedCapture::failure))
            assertEquals(listOf(foreign), queue.snapshot("foreign").pending.map { it.payload.id })
            assertTrue(queue.snapshot("owner").lastSynced != null)
            assertEquals(listOf(QuarantinedCapture(broken, brokenBody)), queue.quarantined("owner"))
            assertTrue(queue.quarantined("foreign").isEmpty())
        }
        open().use { queue ->
            assertEquals(listOf(QuarantinedCapture(broken, brokenBody)), queue.quarantined("owner"))
            queue.discardQuarantined("owner", listOf(broken))
            assertTrue(queue.quarantined("owner").isEmpty())
            assertEquals(2, queue.snapshot("owner").pending.size)
        }
    }

    private fun withDatabase(test: (() -> SqliteQueue) -> Unit) = withNamedDatabase { open, _ -> test(open) }

    private fun withNamedDatabase(test: (() -> SqliteQueue, String) -> Unit) {
        val name = "outbox-test-${UUID.randomUUID()}.db"
        try {
            test({ SqliteQueue(context, name) }, name)
        } finally {
            context.deleteDatabase(name)
        }
    }
}
