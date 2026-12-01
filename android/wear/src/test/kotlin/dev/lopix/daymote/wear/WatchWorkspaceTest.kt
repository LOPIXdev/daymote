package dev.lopix.daymote.wear

import androidx.lifecycle.viewModelScope
import dev.lopix.daymote.core.CaptureDraft
import dev.lopix.daymote.core.CaptureMethod
import dev.lopix.daymote.core.CaptureSource
import dev.lopix.daymote.core.InitialReview
import dev.lopix.daymote.nativecapture.ConnectionStore
import dev.lopix.daymote.nativecapture.DeviceConnection
import dev.lopix.daymote.nativecapture.FakeOutbox
import dev.lopix.daymote.nativecapture.QueueSnapshot
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class WatchWorkspaceTest {
    private val captureTime = Instant.parse("2026-11-29T12:30:01.123456Z")
    private val id = UUID.fromString("d1e3dda6-af48-49aa-bdac-2a133c657bbf")
    private val original = "  Watch thought 💡\n"
    private val token = "dm1.${"a".repeat(32)}.capture.${"b".repeat(32)}.${"x".repeat(43)}"

    @Test
    fun `fake system speech result waits for review and keeps the exact first final transcript`() = runTest {
        exercise { watch, outbox ->
            assertTrue(watch.startInput(CaptureMethod.DICTATION))
            val input = checkNotNull(watch.activeInput)
            assertFalse(watch.startInput(CaptureMethod.TEXT))
            watch.receiveInput(CaptureMethod.DICTATION, original)
            watch.receiveInput(CaptureMethod.DICTATION, "Late result")
            assertEquals(original, watch.review?.raw)
            assertEquals(original, watch.review?.text)
            watch.changeReview("Corrected")
            val owner = DeviceConnection(checkNotNull(watch.url), token, true)
            assertTrue(outbox.observe(owner).value.pending.isEmpty())
            watch.saveReview()
            advanceUntilIdle()
            val body = watch.pending.single().payload
            assertEquals(input.draft.id, body.id)
            assertEquals(input.draft.capturedAt, body.capturedAt)
            assertEquals(CaptureMethod.DICTATION, body.captureMethod)
            assertEquals(CaptureSource.WEAR, body.source)
            assertEquals(listOf(original), body.transcriptSegments)
            assertEquals(original, body.transcript)
            assertNull(body.originalText)
            assertEquals(InitialReview(text = "Corrected"), body.initialReview)
            assertEquals("Saved on watch · Pending", watch.notice?.text)
            watch.retryPending()
            advanceUntilIdle()
            assertEquals("Retry queued.", watch.notice?.text)
            assertEquals(body, watch.pending.single().payload)
            outbox.publish(owner, QueueSnapshot(lastSynced = body.id))
            advanceUntilIdle()
            assertTrue(watch.pending.isEmpty())
            assertEquals("Synced", watch.notice?.text)
        }
    }

    @Test
    fun `fake canceled or empty speech and unavailable providers leave text capture usable`() = runTest {
        exercise { watch, _ ->
            watch.startInput(CaptureMethod.DICTATION)
            watch.endInput(CaptureMethod.DICTATION, "Speech canceled.")
            watch.receiveInput(CaptureMethod.DICTATION, "Late result")
            assertNull(watch.review)
            assertFalse(checkNotNull(watch.notice).error)

            watch.startInput(CaptureMethod.DICTATION)
            watch.receiveInput(CaptureMethod.DICTATION, " \n")
            assertNull(watch.review)
            assertTrue(checkNotNull(watch.notice).error)

            watch.startInput(CaptureMethod.TEXT)
            watch.useInlineText()
            assertTrue(watch.inlineText)
            watch.receiveInput(CaptureMethod.TEXT, "Typed instead")
            assertEquals(CaptureMethod.TEXT, watch.review?.input?.type)
            assertFalse(watch.inlineText)
            watch.cancelReview()
            watch.saveReview()
            advanceUntilIdle()
            assertNull(watch.review)
            assertTrue(watch.pending.isEmpty())
        }
    }

    @Test
    fun `an unconfigured watch keeps the draft until an owner is set locally`() = runTest {
        exercise(connected = false) { watch, _ ->
            watch.startInput(CaptureMethod.TEXT)
            val started = watch.activeInput?.draft
            watch.receiveInput(CaptureMethod.TEXT, original)
            watch.saveReview()
            advanceUntilIdle()
            assertTrue(watch.pending.isEmpty())
            assertEquals(original, watch.review?.raw)

            watch.saveConnection("https://example.test/api/v1", token.replace(".capture.", ".phone."), {})
            advanceUntilIdle()
            assertTrue(watch.connectionNotice?.error == true)
            assertTrue(watch.pending.isEmpty())

            watch.saveConnection("https://example.test/api/v1", token) {}
            advanceUntilIdle()
            watch.saveReview()
            advanceUntilIdle()
            val body = watch.pending.single().payload
            assertEquals(started?.capturedAt, body.capturedAt)
            assertEquals(started?.id, body.id)
            assertEquals(CaptureMethod.TEXT, body.captureMethod)
            assertEquals(original, body.originalText)
            assertNull(body.initialReview)
            assertTrue(body.transcriptSegments.isEmpty())
        }
    }

    @Test
    fun `blank oversized or invalid edited text cannot be saved`() = runTest {
        exercise { watch, _ ->
            watch.startInput(CaptureMethod.TEXT)
            watch.receiveInput(CaptureMethod.TEXT, original)
            watch.changeReview("\u0085\u00a0\n")
            watch.saveReview()
            advanceUntilIdle()
            assertEquals(original, watch.review?.raw)
            assertTrue(watch.pending.isEmpty())
            assertFalse(validWatchText("broken\ud800"))
            assertTrue(validWatchText("💡".repeat(10_000)))
            assertFalse(validWatchText("💡".repeat(10_001)))
        }
    }

    @Test
    fun `closing setup clears in-memory form values and keeps the saved connection`() = runTest {
        exercise { watch, _ ->
            val savedUrl = watch.url
            watch.openConnection()
            assertEquals(savedUrl, watch.connectionAddress)
            watch.changeConnectionAddress("https://test.example/api/v1")
            watch.changeConnectionToken(token)
            assertEquals(token, watch.connectionToken)
            watch.closeConnection()
            assertEquals("", watch.connectionToken)
            assertEquals("", watch.connectionAddress)
            assertEquals(savedUrl, watch.url)
        }
    }

    private suspend fun TestScope.exercise(
        connected: Boolean = true,
        test: suspend TestScope.(WatchWorkspace, FakeOutbox) -> Unit,
    ) {
        val dispatcher = StandardTestDispatcher(testScheduler)
        Dispatchers.setMain(dispatcher)
        val initial = if (connected) DeviceConnection("https://example.test/api/v1", token, false) else null
        val store = object : ConnectionStore {
            private var connection = initial
            override fun load() = connection
            override fun save(connection: DeviceConnection) { this.connection = connection }
            override fun forget() { connection = null }
        }
        val outbox = FakeOutbox()
        val watch = WatchWorkspace(store, outbox, allowDebugHttp = false, io = dispatcher, beginDraft = { CaptureDraft(id, captureTime) })
        try {
            advanceUntilIdle()
            test(watch, outbox)
        } finally {
            watch.viewModelScope.cancel()
            Dispatchers.resetMain()
        }
    }
}
