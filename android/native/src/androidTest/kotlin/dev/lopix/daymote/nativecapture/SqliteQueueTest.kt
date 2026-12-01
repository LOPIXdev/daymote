package dev.lopix.daymote.nativecapture

import androidx.test.platform.app.InstrumentationRegistry
import dev.lopix.daymote.core.CaptureDraft
import dev.lopix.daymote.core.CaptureSource
import dev.lopix.daymote.core.InputType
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
        .payload(CaptureSource.WEAR, InputType.VOICE, "  Original 💡\n", "Reviewed")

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
                queue.enqueue(originalOwner.scope, payload.copy(text = "Different"))
            }
        }
        open().use { reopened ->
            assertEquals(listOf(QueuedCapture(payload)), reopened.snapshot(restoredOwner.scope).pending)
            assertEquals(QueueSnapshot(), reopened.snapshot(differentOwner.scope))
            assertEquals(QueueSnapshot(), reopened.snapshot(otherServer.scope))
            reopened.discard(differentOwner.scope, listOf(payload.id))
            assertEquals(payload, reopened.snapshot(originalOwner.scope).pending.single().payload)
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

    private fun withDatabase(test: (() -> SqliteQueue) -> Unit) {
        val name = "outbox-test-${UUID.randomUUID()}.db"
        try {
            test { SqliteQueue(context, name) }
        } finally {
            context.deleteDatabase(name)
        }
    }
}
