package dev.lopix.daymote.nativecapture

import dev.lopix.daymote.core.CaptureApiException
import dev.lopix.daymote.core.CaptureCreate
import dev.lopix.daymote.core.CaptureDraft
import dev.lopix.daymote.core.CaptureSource
import dev.lopix.daymote.core.InputType
import java.time.Instant
import java.util.UUID
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class QueueDrainTest {
    private val timestamp = Instant.parse("2026-11-29T12:10:30.123456Z")
    private val capture = CaptureDraft(UUID.randomUUID(), timestamp)
        .payload(CaptureSource.WEAR, InputType.VOICE, "Original", "Reviewed")

    @Test
    fun `lost response retries the exact create and acknowledges the existing edited record once`() {
        MockWebServer().use { server ->
            val queue = MemoryQueue(listOf(capture))
            val api = DeviceConnection(server.url("/api/v1").toString(), "x".repeat(43), true).client()
            server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
            assertTrue(drainQueue(queue, OWNER, { true }) { api.create(it) })
            assertEquals(QueuedCapture(capture, QueueFailure.NETWORK), queue.snapshot(OWNER).pending.single())
            assertNull(queue.snapshot(OWNER).lastSynced)
            val first = server.takeRequest().body.readUtf8()

            server.enqueue(MockResponse().setResponseCode(200).setBody(record(capture.id)))
            assertFalse(drainQueue(queue, OWNER, { true }) { api.create(it) })
            assertEquals(first, server.takeRequest().body.readUtf8())
            assertEquals(QueueSnapshot(lastSynced = capture.id), queue.snapshot(OWNER))
            assertFalse(drainQueue(queue, OWNER, { true }) { error("Already acknowledged") })
        }
    }

    @Test
    fun `authentication failure pauses the whole scope until explicit retry`() {
        val other = capture.copy(id = UUID.randomUUID())
        val queue = MemoryQueue(listOf(capture, other))
        val sent = mutableListOf<UUID>()
        assertFalse(drainQueue(queue, OWNER, { true }) {
            sent.add(it.id)
            throw CaptureApiException(401, "unauthorized")
        })
        assertEquals(listOf(capture.id), sent)
        assertEquals(QueueFailure.AUTH, queue.snapshot(OWNER).pending.first().failure)
        assertFalse(drainQueue(queue, OWNER, { true }) { error("Auth is paused") })
        queue.clearAuth(OWNER)
        assertFalse(drainQueue(queue, OWNER, { true }) { sent.add(it.id) })
        assertEquals(listOf(capture.id, capture.id, other.id), sent)
    }

    @Test
    fun `deleted conflicting and invalid ids stay actionable without blocking later captures`() {
        val conflict = capture.copy(id = UUID.randomUUID())
        val invalid = capture.copy(id = UUID.randomUUID())
        val valid = capture.copy(id = UUID.randomUUID())
        val queue = MemoryQueue(listOf(capture, conflict, invalid, valid))
        assertFalse(drainQueue(queue, OWNER, { true }) {
            when (it.id) {
                capture.id -> throw CaptureApiException(409, "capture_deleted")
                conflict.id -> throw CaptureApiException(409, "capture_id_conflict")
                invalid.id -> throw CaptureApiException(422, "invalid_request")
            }
        })
        assertEquals(listOf(QueueFailure.DELETED, QueueFailure.CONFLICT, QueueFailure.REJECTED),
            queue.snapshot(OWNER).pending.map(QueuedCapture::failure))
        assertEquals(valid.id, queue.snapshot(OWNER).lastSynced)
        assertFalse(drainQueue(queue, OWNER, { true }) { error("Terminal items stay queued without resubmission") })
    }

    @Test
    fun `rate limits server errors and unconfirmed acknowledgements back off without removal`() {
        for (status in listOf(408, 425, 429, 500, 503)) {
            val queue = MemoryQueue(listOf(capture))
            assertTrue(drainQueue(queue, OWNER, { true }) { throw CaptureApiException(status, null) })
            assertEquals(QueueFailure.SERVER, queue.snapshot(OWNER).pending.single().failure)
        }
        MockWebServer().use { server ->
            val queue = MemoryQueue(listOf(capture))
            val api = DeviceConnection(server.url("/api/v1").toString(), "x".repeat(43), true).client()
            server.enqueue(MockResponse().setResponseCode(201).setBody(record(UUID.randomUUID())))
            assertTrue(drainQueue(queue, OWNER, { true }) { api.create(it) })
            assertEquals(QueueFailure.UNCONFIRMED, queue.snapshot(OWNER).pending.single().failure)
            assertNull(queue.snapshot(OWNER).lastSynced)
        }
    }

    @Test
    fun `an owner switch stops the drain before the next request`() {
        val queue = MemoryQueue(listOf(capture, capture.copy(id = UUID.randomUUID())))
        var active = true
        assertFalse(drainQueue(queue, OWNER, { active }) { active = false })
        assertEquals(capture.id, queue.snapshot(OWNER).lastSynced)
        assertEquals(1, queue.snapshot(OWNER).pending.size)
    }

    private fun record(id: UUID) = """
        {"id":"$id","raw_text":"Original","text":"Edited after acceptance","captured_at":"$timestamp",
         "received_at":"$timestamp","source":"wear","input_type":"voice"}
    """.trimIndent()

    private class MemoryQueue(captures: List<CaptureCreate>) : QueueStore {
        private val rows = captures.associateTo(linkedMapOf()) { it.id to QueuedCapture(it) }
        private var acknowledged: UUID? = null
        override fun snapshot(scope: String) = QueueSnapshot(rows.values.toList(), acknowledged)
        override fun enqueue(scope: String, capture: CaptureCreate) { rows[capture.id] = QueuedCapture(capture) }
        override fun acknowledge(scope: String, id: UUID) { rows.remove(id); acknowledged = id }
        override fun fail(scope: String, id: UUID, failure: QueueFailure) {
            rows[id] = checkNotNull(rows[id]).copy(failure = failure)
        }
        override fun clearAuth(scope: String) { rows.replaceAll { _, row -> row.copy(failure = null) } }
        override fun discard(scope: String, ids: List<UUID>) { ids.forEach(rows::remove) }
    }

    private companion object { const val OWNER = "test-owner" }
}
