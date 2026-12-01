package dev.lopix.daymote.mobile

import androidx.lifecycle.viewModelScope
import dev.lopix.daymote.core.CaptureDraft
import dev.lopix.daymote.core.CaptureRecord
import dev.lopix.daymote.core.CaptureSource
import dev.lopix.daymote.core.InputType
import dev.lopix.daymote.nativecapture.ConnectionStore
import dev.lopix.daymote.nativecapture.DeviceConnection
import dev.lopix.daymote.nativecapture.FakeOutbox
import dev.lopix.daymote.nativecapture.QueueFailure
import dev.lopix.daymote.nativecapture.QueueSnapshot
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
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.Json
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class MobileWorkspaceTest {
    private val captureTime = Instant.parse("2026-11-29T11:06:05.123456Z")
    private val id = UUID.fromString("c7f359e1-f25a-4b84-b05e-3758271c90d3")
    private val ownerId = "a".repeat(32)
    private val token = "dm1.$ownerId.phone.${"b".repeat(32)}.${"t".repeat(43)}"
    private val foreignToken = token.replace(ownerId, "c".repeat(32))
    private val raw = "  A thought 💡\n"

    @Test
    fun `local acceptance follows persistence and only an acknowledgement shows Synced`() = runTest {
        exercise { model, server, outbox ->
            val owner = DeviceConnection(checkNotNull(model.url), token, true)
            model.changeText("A")
            val started = model.editor.draft
            model.changeText(raw)
            outbox.enqueueError = IOException("fixture")
            model.saveDraft()
            advanceUntilIdle()
            assertTrue(model.pending.isEmpty())
            assertEquals(raw, model.editor.text)
            assertTrue(model.captureStatus.orEmpty().startsWith("Could not save"))
            outbox.enqueueError = null
            model.saveDraft()
            advanceUntilIdle()
            val saved = model.pending.single().payload
            assertEquals(started?.id, saved.id)
            assertEquals(started?.capturedAt, saved.capturedAt)
            assertEquals(raw, saved.rawText)
            assertEquals("Saved on device · Pending", model.captureStatus)
            assertEquals("", model.editor.text)
            assertEquals(0, server.requestCount)
            outbox.publish(owner, QueueSnapshot(lastSynced = saved.id))
            advanceUntilIdle()
            assertEquals("Synced", model.captureStatus)
        }
    }

    @Test
    fun `speech rounds carry the selected English Turkish or system language configuration`() = runTest {
        exercise { model, _, _ ->
            val requestedLanguages = listOf(
                SpeechLanguage.ENGLISH to "en-US",
                SpeechLanguage.TURKISH to "tr-TR",
                SpeechLanguage.SYSTEM to null,
            )
            for ((language, expectedTag) in requestedLanguages) {
                for (engine in SpeechEngine.entries) {
                    val attempt = checkNotNull(model.beginVoice(engine, language))
                    assertEquals(expectedTag, attempt.language.tag)
                    model.voiceFailed(attempt.round, "Fake recognition canceled")
                }
            }
        }
    }

    @Test
    fun `fake final results append to edited display text and save the first capture once`() = runTest {
        exercise { model, server, _ ->
            val first = checkNotNull(model.beginVoice(SpeechEngine.ON_DEVICE, SpeechLanguage.ENGLISH))
            model.voicePartial(first.round, "A thought")
            assertEquals("A thought", model.voice?.partial)
            assertNull(model.editor.payload())
            model.voiceResult(first.round, raw)
            assertNull(model.voice)
            assertEquals(raw, model.editor.original)
            assertEquals(raw, model.editor.text)
            model.changeText("  Reviewed")

            val second = checkNotNull(model.beginVoice(SpeechEngine.ON_DEVICE, SpeechLanguage.ENGLISH))
            assertEquals(first.draft, second.draft)
            assertFalse(first.round == second.round)
            model.voicePhase(first.round, VoicePhase.TRANSCRIBING)
            model.voicePartial(first.round, "Stale partial")
            model.voiceResult(first.round, raw)
            model.voiceFailed(first.round, "Stale error")
            assertEquals(second, model.voice)
            model.voicePartial(second.round, "Unfinished")
            model.saveDraft()
            advanceUntilIdle()
            assertEquals("  Reviewed", model.editor.text)
            assertTrue(model.pending.isEmpty())
            model.voiceResult(second.round, "second thought")
            model.voiceResult(second.round, "second thought")
            assertEquals("  Reviewed second thought", model.editor.text)

            model.changeText("  Edited again\n")
            val third = checkNotNull(model.beginVoice(SpeechEngine.SYSTEM, SpeechLanguage.ENGLISH))
            assertEquals(first.draft, third.draft)
            model.voiceResult(third.round, "third thought ")
            assertEquals("  Edited again\nthird thought ", model.editor.text)
            assertTrue(model.pending.isEmpty())
            assertEquals(0, server.requestCount)
            model.saveDraft()
            model.saveDraft()
            advanceUntilIdle()
            model.saveDraft()
            advanceUntilIdle()
            val sent = model.pending.single().payload
            assertEquals(raw, sent.rawText)
            assertEquals("  Edited again\nthird thought ", sent.text)
            assertEquals(InputType.VOICE, sent.inputType)
            assertEquals(id, sent.id)
            assertEquals(captureTime, sent.capturedAt)
            assertNull(model.editor.draft)
        }
    }

    @Test
    fun `fake canceled denied error and empty continuations preserve the reviewed draft`() = runTest {
        exercise { model, _, _ ->
            val first = checkNotNull(model.beginVoice(SpeechEngine.SYSTEM, SpeechLanguage.TURKISH))
            model.voiceResult(first.round, raw)
            model.changeText("Reviewed")
            val reviewed = model.editor
            for (failure in listOf("Canceled", "Permission denied", "Provider error")) {
                val attempt = checkNotNull(model.beginVoice(SpeechEngine.ON_DEVICE, SpeechLanguage.TURKISH))
                assertEquals(first.draft, attempt.draft)
                model.voicePartial(attempt.round, "Unfinished")
                model.voiceFailed(attempt.round, failure, canTrySystem = failure == "Provider error")
                model.voiceResult(attempt.round, "Delayed final")
                assertNull(model.voice)
                assertEquals(failure, model.voiceError)
                assertEquals(failure == "Provider error", model.offerSystemSpeech)
                assertEquals(reviewed, model.editor)
            }
            for (emptyResult in listOf(null, "  \n")) {
                val empty = checkNotNull(model.beginVoice(SpeechEngine.ON_DEVICE, SpeechLanguage.TURKISH))
                model.voicePartial(empty.round, "Unfinished")
                model.voiceResult(empty.round, emptyResult)
                assertNull(model.voice)
                assertTrue(model.offerSystemSpeech)
                assertEquals(reviewed, model.editor)
            }
            model.changeText("Reviewed with keyboard")
            assertEquals(raw, model.editor.original)
            assertEquals("Reviewed with keyboard", model.editor.text)
            assertTrue(model.pending.isEmpty())
        }
    }

    @Test
    fun `clear draft starts a new capture and ignores the prior fake final result`() = runTest {
        exercise { model, _, _ ->
            val first = checkNotNull(model.beginVoice(SpeechEngine.SYSTEM, SpeechLanguage.SYSTEM))
            model.voiceResult(first.round, raw)
            model.clearDraft()
            assertNull(model.editor.payload())
            val next = checkNotNull(model.beginVoice(SpeechEngine.SYSTEM, SpeechLanguage.SYSTEM))
            assertFalse(first.draft.id == next.draft.id)
            assertEquals(captureTime.plusSeconds(1), next.draft.capturedAt)
            model.voiceResult(first.round, "Prior final")
            assertEquals(next, model.voice)
            assertNull(model.editor.payload())
            model.voiceResult(next.round, "New original")
            assertEquals("New original", model.editor.original)
            assertEquals(next.draft, model.editor.draft)
        }
    }

    @Test
    fun `fake canceled denied and empty speech attempts leave typed capture available`() = runTest {
        exercise { model, server, _ ->
            val attempt = checkNotNull(model.beginVoice(SpeechEngine.SYSTEM, SpeechLanguage.SYSTEM))
            model.voiceFailed(attempt.round, "Canceled")
            model.voiceResult(attempt.round, "Delayed final")
            assertNull(model.editor.payload())
            val denied = checkNotNull(model.beginVoice(SpeechEngine.SYSTEM, SpeechLanguage.SYSTEM))
            model.voiceFailed(denied.round, "Permission denied")
            assertEquals("Permission denied", model.voiceError)
            val empty = checkNotNull(model.beginVoice(SpeechEngine.ON_DEVICE, SpeechLanguage.SYSTEM))
            model.voicePartial(empty.round, "Unfinished")
            model.voiceResult(empty.round, null)
            assertTrue(model.offerSystemSpeech)
            model.changeText("Typed instead")
            assertEquals(InputType.TEXT, model.editor.payload()?.inputType)
            assertNull(model.beginVoice(SpeechEngine.SYSTEM, SpeechLanguage.SYSTEM))
            model.changeText("")
            val fresh = checkNotNull(model.beginVoice(SpeechEngine.SYSTEM, SpeechLanguage.SYSTEM))
            model.voiceFailed(fresh.round, "Canceled")
            assertNull(model.editor.draft)
            assertEquals(0, server.requestCount)
        }
    }

    @Test
    fun `same owner renewal retains pending text and a foreign owner cannot see it`() = runTest {
        exercise { model, server, outbox ->
            val owner = DeviceConnection(checkNotNull(model.url), token, true)
            model.changeText(raw)
            model.saveDraft()
            advanceUntilIdle()
            val pending = model.pending.single()
            outbox.publish(owner, QueueSnapshot(listOf(pending.copy(failure = QueueFailure.AUTH))))
            advanceUntilIdle()
            assertTrue(model.pending.single().error.orEmpty().contains("Access denied"))
            val url = server.url("/api/v1").toString()
            model.saveConnection(url, token.replace(".phone.", ".capture."))
            advanceUntilIdle()
            assertTrue(model.settingsStatus.orEmpty().contains("phone device token"))
            assertEquals(raw, model.pending.single().payload.rawText)
            model.saveConnection(url, foreignToken)
            advanceUntilIdle()
            assertTrue(model.pending.isEmpty())
            val replacement = token.substringBeforeLast('.') + "." + "y".repeat(43)
            model.saveConnection(url, replacement)
            advanceUntilIdle()
            assertEquals(raw, model.pending.single().payload.rawText)
            model.forgetConnection()
            advanceUntilIdle()
            assertTrue(model.pending.isEmpty())
        }
    }

    @Test
    fun `first inbox GET recovers from a disconnected response within one refresh`() = runTest {
        exercise { model, server, _ ->
            server.enqueue(disconnect())
            server.enqueue(response(200, "[${record()}]"))

            model.refreshInbox()
            advanceUntilIdle()

            assertEquals(2, server.requestCount)
            assertEquals(id, model.records?.single()?.id)
            assertNull(model.inboxError)
            assertFalse(model.busy)
            repeat(2) {
                val request = server.takeRequest()
                assertEquals("GET", request.method)
                assertEquals("/api/v1/captures", request.path)
            }
        }
    }

    @Test
    fun `two broken inbox responses keep same connection records and show a refresh error`() = runTest {
        exercise { model, server, _ ->
            server.enqueue(response(200, "[${record()}]"))
            model.refreshInbox()
            advanceUntilIdle()
            val previous = checkNotNull(model.records)

            repeat(2) { server.enqueue(disconnect()) }
            model.refreshInbox()
            advanceUntilIdle()
            assertEquals(3, server.requestCount)
            assertEquals(previous, model.records)
            assertEquals("Could not reach the API. Check your connection and try again.", model.inboxError)
            assertFalse(model.busy)

            server.enqueue(response(200, "[]"))
            model.refreshInbox()
            advanceUntilIdle()
            assertEquals(4, server.requestCount)
            assertTrue(checkNotNull(model.records).isEmpty())
            assertNull(model.inboxError)
        }
    }

    @Test
    fun `leaving inbox cancels the scheduled retry before changing credentials`() = runTest {
        exercise { model, server, _ ->
            server.enqueue(response(200, "[${record()}]"))
            model.refreshInbox()
            advanceUntilIdle()
            assertEquals(id, model.records?.single()?.id)

            server.enqueue(disconnect())
            server.enqueue(response(200, "[]"))
            model.refreshInbox()
            runCurrent()
            assertEquals(2, server.requestCount)
            assertTrue(model.busy)
            model.cancelInboxRefresh()
            advanceUntilIdle()
            assertEquals(2, server.requestCount)
            assertFalse(model.busy)

            model.saveConnection(checkNotNull(model.url), foreignToken)
            advanceUntilIdle()
            assertNull(model.records)
            assertNull(model.inboxError)
            model.refreshInbox()
            advanceUntilIdle()
            assertEquals(3, server.requestCount)
            assertTrue(checkNotNull(model.records).isEmpty())
        }
    }

    @Test
    fun `invalid responses are not retried and an auth rejection clears previous records`() = runTest {
        exercise { model, server, _ ->
            server.enqueue(response(200, "[${record()}]"))
            model.refreshInbox()
            advanceUntilIdle()

            server.enqueue(response(200, "invalid JSON"))
            model.refreshInbox()
            advanceUntilIdle()
            assertEquals(2, server.requestCount)
            assertEquals(id, model.records?.single()?.id)
            assertTrue(model.inboxError.orEmpty().startsWith("Could not verify"))

            server.enqueue(response(422, """{"detail":"invalid_request"}"""))
            model.refreshInbox()
            advanceUntilIdle()
            assertEquals(3, server.requestCount)
            assertEquals(id, model.records?.single()?.id)

            model.startEdit(checkNotNull(model.records).single())
            server.enqueue(response(401, """{"detail":"unauthorized"}"""))
            model.refreshInbox()
            advanceUntilIdle()
            assertEquals(4, server.requestCount)
            assertNull(model.records)
            assertNull(model.edit)
            assertTrue(model.inboxError.orEmpty().startsWith("Access denied"))
        }
    }

    @Test
    fun `inbox edit saves only display text and preserves draft after a failed request`() = runTest {
        exercise { model, server, _ ->
            server.enqueue(response(200, "[${record()}]"))
            model.refreshInbox()
            advanceUntilIdle()
            val original = checkNotNull(model.records).single()
            model.startEdit(original)
            model.changeEdit("Edited")
            server.enqueue(disconnect())
            model.saveEdit(original)
            advanceUntilIdle()
            assertEquals(2, server.requestCount)
            assertEquals("Edited", model.edit?.text)
            assertEquals(raw, model.records?.single()?.rawText)
            assertEquals("Could not reach the API. Check your connection and try again.", model.inboxError)

            server.enqueue(response(200, record(text = "Edited")))
            model.saveEdit(original)
            advanceUntilIdle()
            assertNull(model.edit)
            assertEquals(original.copy(text = "Edited"), model.records?.single())

            assertEquals("GET", server.takeRequest().method)
            repeat(2) {
                val edit = server.takeRequest()
                assertEquals("PATCH", edit.method)
                assertEquals("/api/v1/captures/$id", edit.path)
                assertEquals("""{"text":"Edited"}""", edit.body.readUtf8())
            }
            assertEquals(3, server.requestCount)
        }
    }

    @Test
    fun `micro sessions match the web boundary and use Istanbul time`() {
        val latest = item("00000000-0000-0000-0000-000000000002", captureTime)
        val tie = item("00000000-0000-0000-0000-000000000001", captureTime)
        val exactlyTen = item("00000000-0000-0000-0000-000000000003", captureTime.minusSeconds(600))
        val justOver = item("00000000-0000-0000-0000-000000000004", captureTime.minusSeconds(1200).minusNanos(1000))
        assertEquals(listOf(listOf(tie, latest, exactlyTen), listOf(justOver)),
            inboxSessions(listOf(justOver, exactlyTen, latest, tie)))
        assertEquals("29 Nov 2026, 14:06", displayTime(captureTime))
    }

    @Test
    fun `capture text validation preserves the contract for whitespace and Unicode`() {
        assertFalse(validText("\u0085\u00a0\u001e"))
        assertFalse(validText("text\ud800"))
        assertTrue(validText("💡".repeat(10_000)))
        assertFalse(validText("💡".repeat(10_001)))
        assertTrue(validText(" a "))
    }

    private suspend fun TestScope.exercise(
        test: suspend TestScope.(MobileWorkspace, MockWebServer, FakeOutbox) -> Unit,
    ) {
        MockWebServer().use { server ->
            val dispatcher = StandardTestDispatcher(testScheduler)
            Dispatchers.setMain(dispatcher)
            val initial = DeviceConnection(server.url("/api/v1").toString(), token, true)
            val store = object : ConnectionStore {
                private var connection: DeviceConnection? = initial
                override fun load() = connection
                override fun save(connection: DeviceConnection) { this.connection = connection }
                override fun forget() { connection = null }
            }
            val outbox = FakeOutbox()
            var draftsStarted = 0L
            val model = MobileWorkspace(store, outbox, allowDebugHttp = true, io = dispatcher, beginDraft = {
                val offset = draftsStarted++
                CaptureDraft(UUID(id.mostSignificantBits, id.leastSignificantBits + offset), captureTime.plusSeconds(offset))
            })
            try {
                advanceUntilIdle()
                test(model, server, outbox)
            } finally {
                model.viewModelScope.cancel()
                Dispatchers.resetMain()
            }
        }
    }

    private fun response(status: Int, body: String = "") = MockResponse().setResponseCode(status).setBody(body)

    private fun disconnect() = MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)

    private fun record(text: String = raw) = """
        {
            "id":"$id", "raw_text":${Json.encodeToString(raw)}, "text":${Json.encodeToString(text)},
            "captured_at":"$captureTime", "received_at":"$captureTime", "source":"android",
            "input_type":"text"
        }
    """.trimIndent()

    private fun item(id: String, time: Instant): CaptureRecord =
        CaptureRecord(UUID.fromString(id), raw, raw, time, time, CaptureSource.ANDROID, InputType.TEXT)
}
