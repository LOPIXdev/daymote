package dev.lopix.daymote.wear

import android.app.Activity
import android.speech.RecognizerIntent
import androidx.lifecycle.viewModelScope
import dev.lopix.daymote.core.CaptureDraft
import dev.lopix.daymote.core.CaptureMethod
import dev.lopix.daymote.core.CaptureSource
import dev.lopix.daymote.core.InitialReview
import dev.lopix.daymote.nativecapture.ConnectionStore
import dev.lopix.daymote.nativecapture.DeviceConnection
import dev.lopix.daymote.nativecapture.FakeOutbox
import dev.lopix.daymote.nativecapture.QueueFailure
import dev.lopix.daymote.nativecapture.QueueSnapshot
import dev.lopix.daymote.nativecapture.QueuedCapture
import java.io.IOException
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
            assertFalse(watch.delegateInput(CaptureMethod.TEXT))
            assertTrue(watch.delegateInput(CaptureMethod.DICTATION))
            val input = checkNotNull(watch.activeInput)
            assertFalse(watch.delegateInput(CaptureMethod.TEXT))
            watch.speechResult(Activity.RESULT_OK, listOf("", original, "Alternative"))
            watch.speechResult(Activity.RESULT_OK, listOf("Late result"))
            assertEquals(original, watch.review?.raw)
            assertEquals(original, watch.review?.text)
            watch.changeReview("Corrected")
            val owner = DeviceConnection(checkNotNull(watch.url), token, true)
            assertTrue(outbox.observe(owner).value.pending.isEmpty())
            watch.sendReview()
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
            assertEquals("Saved on watch.", watch.notice?.text)
            assertEquals("Pending", watch.deliveryLabel(watch.pending.single()))
            assertNull(watch.lastReceipt)
            watch.retryPending()
            advanceUntilIdle()
            assertEquals("Retry queued.", watch.deliveryNotice?.text)
            assertEquals(body, watch.pending.single().payload)
            outbox.publish(owner, QueueSnapshot(listOf(QueuedCapture(body, QueueFailure.UNCONFIRMED))))
            advanceUntilIdle()
            assertEquals(body, watch.pending.single().payload)
            assertEquals("Pending", watch.deliveryLabel(watch.pending.single()))
            assertNull(watch.lastReceipt)
            val other = QueuedCapture(body.copy(id = UUID.randomUUID()))
            outbox.publish(owner, QueueSnapshot(listOf(other), lastSynced = body.id))
            advanceUntilIdle()
            assertEquals(other, watch.pending.single())
            assertEquals(body.id, watch.lastReceipt)
        }
    }

    @Test
    fun `fake canceled or empty speech and unavailable providers leave text capture usable`() = runTest {
        exercise { watch, _ ->
            watch.delegateInput(CaptureMethod.DICTATION)
            watch.speechResult(Activity.RESULT_CANCELED, null)
            watch.speechResult(Activity.RESULT_OK, listOf("Late result"))
            assertNull(watch.review)
            assertFalse(checkNotNull(watch.notice).error)

            watch.delegateInput(CaptureMethod.DICTATION)
            watch.speechResult(Activity.RESULT_OK, listOf(" \n"))
            assertNull(watch.review)
            assertTrue(checkNotNull(watch.notice).error)

            watch.delegateInput(CaptureMethod.TEXT)
            watch.keyboardResult(Activity.RESULT_FIRST_USER)
            assertTrue(watch.inlineText)
            watch.changeInlineText("Typed instead")
            watch.reviewInlineText()
            assertEquals(CaptureMethod.TEXT, watch.review?.input?.type)
            assertFalse(watch.inlineText)
            watch.cancelReview()
            watch.sendReview()
            advanceUntilIdle()
            assertNull(watch.review)
            assertTrue(watch.pending.isEmpty())
        }
    }

    @Test
    fun `delegated speech reports provider failures and ignores a canceled round's result`() = runTest {
        exercise { watch, _ ->
            for ((code, message) in listOf(
                RecognizerIntent.RESULT_NO_MATCH to "No speech recognized.",
                RecognizerIntent.RESULT_NETWORK_ERROR to "Speech provider needs a connection.",
                RecognizerIntent.RESULT_AUDIO_ERROR to "Speech provider could not use the microphone.",
                RecognizerIntent.RESULT_SERVER_ERROR to "The speech provider failed.",
            )) {
                assertTrue(watch.delegateInput(CaptureMethod.DICTATION))
                watch.speechResult(code, null)
                assertEquals(WatchNotice(message, true), watch.notice)
                assertTrue(watch.textFallback)
                assertNull(watch.review)
            }
            assertTrue(watch.delegateInput(CaptureMethod.DICTATION))
            watch.speechLaunchFailed(permissionDenied = true)
            assertEquals("Permission to open the speech provider was denied.", watch.notice?.text)
            assertTrue(watch.delegateInput(CaptureMethod.DICTATION))
            watch.speechLaunchFailed(permissionDenied = false)
            assertEquals("Speech provider unavailable.", watch.notice?.text)

            assertTrue(watch.delegateInput(CaptureMethod.DICTATION))
            watch.cancelInput()
            assertFalse(watch.delegateInput(CaptureMethod.DICTATION))
            watch.speechResult(Activity.RESULT_OK, listOf(original))
            assertNull(watch.review)
            assertTrue(watch.delegateInput(CaptureMethod.DICTATION))
            watch.speechResult(Activity.RESULT_OK, listOf("New result"))
            assertEquals("New result", watch.review?.raw)
        }
    }

    @Test
    fun `an unconfigured watch keeps the draft until an owner is set locally`() = runTest {
        exercise(connected = false) { watch, _ ->
            type(watch, original)
            val started = watch.review?.input?.draft
            assertFalse(watch.canSend)
            watch.sendReview()
            advanceUntilIdle()
            assertTrue(watch.pending.isEmpty())
            assertEquals(original, watch.review?.raw)

            watch.saveConnection("https://example.test/api/v1", token.replace(".capture.", ".phone."), {})
            advanceUntilIdle()
            assertTrue(watch.connectionNotice?.error == true)
            assertTrue(watch.pending.isEmpty())

            watch.saveConnection("https://example.test/api/v1", token) {}
            advanceUntilIdle()
            assertTrue(watch.canSend)
            watch.sendReview()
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
            type(watch, original)
            watch.changeReview("\u0085\u00a0\n")
            watch.sendReview()
            advanceUntilIdle()
            assertEquals(original, watch.review?.raw)
            assertTrue(watch.pending.isEmpty())
            assertFalse(validWatchText("broken\ud800"))
            assertTrue(validWatchText("💡".repeat(10_000)))
            assertFalse(validWatchText("💡".repeat(10_001)))
        }
    }

    @Test
    fun `enqueue failure keeps the draft and prevents sending it to another destination`() = runTest {
        exercise(connected = false) { watch, outbox ->
            val originalUrl = "https://example.test/api/v1"
            val otherUrl = "https://elsewhere.test/api/v1"
            type(watch, original)
            watch.saveConnection(originalUrl, token) {}
            advanceUntilIdle()
            val payload = checkNotNull(watch.review).payload()
            outbox.enqueueError = IOException("Synthetic storage error")
            watch.sendReview()
            advanceUntilIdle()
            assertEquals(payload, watch.review?.payload())
            assertTrue(watch.pending.isEmpty())
            assertTrue(watch.notice?.error == true)

            outbox.enqueueError = null
            watch.saveConnection(otherUrl, token) {}
            advanceUntilIdle()
            assertFalse(watch.canSend)
            watch.sendReview()
            advanceUntilIdle()
            assertTrue(outbox.observe(DeviceConnection(otherUrl, token, false)).value.pending.isEmpty())
            assertEquals(payload, watch.review?.payload())

            watch.saveConnection(originalUrl, replacementToken()) {}
            advanceUntilIdle()
            assertTrue(watch.canSend)
            watch.sendReview()
            advanceUntilIdle()
            assertEquals(payload, watch.pending.single().payload)
        }
    }

    @Test
    fun `authorization pause retry and confirmed discard stay in the selected scope`() = runTest {
        exercise { watch, outbox ->
            val url = checkNotNull(watch.url)
            val first = DeviceConnection(url, token, false)
            val rotated = DeviceConnection(url, replacementToken(), false)
            val otherToken = token.replace("a".repeat(32), "c".repeat(32))
            val other = DeviceConnection(url, otherToken, false)
            val payload = CaptureDraft(id, captureTime).text(CaptureSource.WEAR, original)
            val blocked = QueuedCapture(payload, QueueFailure.AUTH)
            val waiting = QueuedCapture(payload.copy(id = UUID.randomUUID()))
            val terminal = QueuedCapture(payload.copy(id = UUID.randomUUID()), QueueFailure.CONFLICT)
            val last = UUID.randomUUID()
            outbox.publish(first, QueueSnapshot(listOf(blocked, waiting, terminal), last))
            outbox.publish(other, QueueSnapshot(listOf(QueuedCapture(payload))))
            advanceUntilIdle()
            assertTrue(watch.authBlocked)
            assertEquals("Blocked", watch.deliveryLabel(waiting))
            watch.confirmDiscard(id)

            watch.saveConnection(url, otherToken) {}
            advanceUntilIdle()
            assertFalse(watch.authBlocked)
            assertNull(watch.lastReceipt)
            assertNull(watch.discardId)
            watch.discardPending()
            advanceUntilIdle()
            assertEquals(id, watch.pending.single().payload.id)

            watch.saveConnection(url, replacementToken()) {}
            advanceUntilIdle()
            assertEquals(last, watch.lastReceipt)
            assertEquals(listOf(blocked, waiting, terminal), watch.pending)
            watch.retryPending()
            advanceUntilIdle()
            assertEquals(rotated.scope, outbox.lastRetriedScope)
            assertEquals("Retry queued.", watch.deliveryNotice?.text)
            outbox.publish(rotated, QueueSnapshot(listOf(QueuedCapture(payload), waiting, terminal), last))
            advanceUntilIdle()
            assertFalse(watch.authBlocked)
            assertEquals("Pending", watch.deliveryLabel(waiting))
            assertEquals("Blocked", watch.deliveryLabel(terminal))

            watch.confirmDiscard(terminal.payload.id)
            watch.discardPending()
            advanceUntilIdle()
            assertEquals(listOf(id, waiting.payload.id), watch.pending.map { it.payload.id })
            assertEquals(id, outbox.observe(other).value.pending.single().payload.id)
            watch.forgetConnection {}
            advanceUntilIdle()
            assertTrue(watch.pending.isEmpty())
            assertNull(watch.lastReceipt)
            assertEquals(2, outbox.observe(rotated).value.pending.size)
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

    private fun type(watch: WatchWorkspace, value: String) {
        assertTrue(watch.delegateInput(CaptureMethod.DICTATION))
        watch.speechResult(Activity.RESULT_CANCELED, null)
        assertTrue(watch.delegateInput(CaptureMethod.TEXT))
        watch.keyboardResult(Activity.RESULT_OK, value)
    }

    private fun replacementToken() = token.substringBeforeLast('.') + "." + "y".repeat(43)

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
