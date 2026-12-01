package dev.lopix.daymote.mobile

import androidx.lifecycle.viewModelScope
import dev.lopix.daymote.core.CaptureDraft
import dev.lopix.daymote.core.CaptureMethod
import dev.lopix.daymote.core.CaptureSource
import dev.lopix.daymote.core.InitialReview
import dev.lopix.daymote.core.MemoryRecord
import dev.lopix.daymote.nativecapture.ConnectionStore
import dev.lopix.daymote.nativecapture.DeviceConnection
import dev.lopix.daymote.core.MemoryCreate
import dev.lopix.daymote.nativecapture.FakeOutbox
import dev.lopix.daymote.nativecapture.MediaFailure
import dev.lopix.daymote.nativecapture.MediaInput
import dev.lopix.daymote.nativecapture.MediaOutbox
import dev.lopix.daymote.nativecapture.MediaProgress
import dev.lopix.daymote.nativecapture.MediaSnapshot
import dev.lopix.daymote.nativecapture.MediaState
import dev.lopix.daymote.nativecapture.QueueFailure
import dev.lopix.daymote.nativecapture.QueueSnapshot
import dev.lopix.daymote.nativecapture.QueuedCapture
import java.io.File
import java.io.IOException
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

@OptIn(ExperimentalCoroutinesApi::class)
class MobileWorkspaceTest {
    @get:Rule val storage = TemporaryFolder()
    private val captureTime = Instant.parse("2026-11-29T11:06:05.123456Z")
    private val id = UUID.fromString("c7f359e1-f25a-4b84-b05e-3758271c90d3")
    private val ownerId = "a".repeat(32)
    private val token = "dm1.$ownerId.phone.${"b".repeat(32)}.${"t".repeat(43)}"
    private val foreignToken = token.replace(ownerId, "c".repeat(32))
    private val raw = "  A thought 💡\n"
    private val day = LocalDate.parse("2026-11-29")
    private val dayPath = "/api/v1/memories?day=2026-11-29&limit=100"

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
            assertEquals(raw, saved.originalText)
            assertEquals(CaptureMethod.TEXT, saved.captureMethod)
            assertEquals(CaptureSource.ANDROID, saved.source)
            assertNull(saved.initialReview)
            assertEquals("Saved on device · Pending", model.captureStatus)
            assertEquals("", model.editor.text)
            assertEquals(0, server.requestCount)
            outbox.publish(owner, QueueSnapshot(pending = model.pending, lastSynced = UUID.randomUUID()))
            advanceUntilIdle()
            assertEquals("Saved on device · Pending", model.captureStatus)
            outbox.publish(owner, QueueSnapshot(lastSynced = saved.id))
            advanceUntilIdle()
            assertEquals("Synced", model.captureStatus)
        }
    }

    @Test
    fun `untouched continuation joins raw segments without a revision and rejects an oversized round`() = runTest {
        exercise { model, _, _ ->
            val first = checkNotNull(model.beginVoice(SpeechEngine.ON_DEVICE, SpeechLanguage.TURKISH))
            model.voiceResult(first.round, "İlk")
            val second = checkNotNull(model.beginVoice(SpeechEngine.ON_DEVICE, SpeechLanguage.TURKISH))
            model.voiceResult(second.round, "İkinci")
            val accepted = model.editor
            assertEquals("İlk\nİkinci", accepted.text)
            assertNull(accepted.payload()?.initialReview)
            val extra = checkNotNull(model.beginVoice(SpeechEngine.ON_DEVICE, SpeechLanguage.TURKISH))
            model.voiceResult(extra.round, "a".repeat(10_000))
            assertEquals(accepted, model.editor)
            assertTrue(model.voiceError.orEmpty().contains("10,000"))

            model.changeText("")
            val resumed = checkNotNull(model.beginVoice(SpeechEngine.SYSTEM, SpeechLanguage.TURKISH))
            model.voiceResult(resumed.round, "Üçüncü")
            assertEquals(listOf("İlk", "İkinci", "Üçüncü"), model.editor.segments)
            assertEquals("Üçüncü", model.editor.payload()?.initialReview?.text)
            assertEquals(first.draft, model.editor.draft)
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
            assertEquals(listOf(raw, "second thought", "third thought "), sent.transcriptSegments)
            assertEquals("$raw\nsecond thought\nthird thought ", sent.transcript)
            assertNull(sent.originalText)
            assertEquals(InitialReview(text = "  Edited again\nthird thought "), sent.initialReview)
            assertEquals(CaptureMethod.DICTATION, sent.captureMethod)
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
            model.microphoneDenied(denied.round)
            assertTrue(model.voiceError.orEmpty().contains("Microphone access"))
            model.voiceUnavailable()
            assertTrue(model.voiceError.orEmpty().contains("recognition is unavailable"))
            assertNull(model.editor.payload())
            val empty = checkNotNull(model.beginVoice(SpeechEngine.ON_DEVICE, SpeechLanguage.SYSTEM))
            model.voicePartial(empty.round, "Unfinished")
            model.voiceResult(empty.round, null)
            assertTrue(model.offerSystemSpeech)
            model.changeText("Typed instead")
            assertEquals(CaptureMethod.TEXT, model.editor.payload()?.captureMethod)
            assertNull(model.beginVoice(SpeechEngine.SYSTEM, SpeechLanguage.SYSTEM))
            model.changeText("")
            val fresh = checkNotNull(model.beginVoice(SpeechEngine.SYSTEM, SpeechLanguage.SYSTEM))
            model.voiceFailed(fresh.round, "Canceled")
            assertNull(model.editor.draft)
            assertEquals(0, server.requestCount)
        }
    }

    @Test
    fun `connection changes cannot reroute a failed draft or a stale discard`() = runTest {
        exercise { model, _, outbox ->
            val url = checkNotNull(model.url)
            model.changeText(raw)
            val draft = checkNotNull(model.editor.draft)
            outbox.enqueueError = IOException("fixture")
            model.saveDraft()
            advanceUntilIdle()
            outbox.enqueueError = null

            model.saveConnection(url, foreignToken)
            advanceUntilIdle()
            assertTrue(model.draftLocked)
            model.saveDraft()
            advanceUntilIdle()
            assertTrue(model.pending.isEmpty())
            assertEquals(draft, model.editor.draft)
            val oldVersion = model.connectionVersion

            model.saveConnection(url, token)
            advanceUntilIdle()
            assertFalse(model.draftLocked)
            model.saveDraft()
            advanceUntilIdle()
            assertEquals(draft.id, model.pending.single().payload.id)
            model.discardPending(draft.id, oldVersion)
            advanceUntilIdle()
            assertEquals(draft.id, model.pending.single().payload.id)
            model.retryPending()
            advanceUntilIdle()
            assertEquals(DeviceConnection(url, token, true).scope, outbox.lastRetriedScope)
        }
    }

    @Test
    fun `Today discovers the server date then previous day uses a bounded authenticated request`() = runTest {
        val utcFixture = Instant.parse("2026-11-29T09:00:00Z")
        val pacific = ZoneId.of("Pacific/Honolulu")
        exercise(today = { utcFixture.atZone(it).toLocalDate() }) { model, server, _ ->
            val yesterday = day.minusDays(1)
            server.enqueue(response(200, page(journalZone = pacific.id)))
            server.enqueue(response(200, page(journalZone = pacific.id, date = yesterday)))
            model.openJournal()
            assertTrue(model.journalLoading)
            advanceUntilIdle()
            assertEquals(pacific, model.zone)
            assertEquals(yesterday, model.day)
            assertTrue(model.records?.isEmpty() == true)
            assertFalse(model.journalLoading)
            assertEquals(dayPath, server.takeRequest().path)
            val corrected = server.takeRequest()
            assertEquals("/api/v1/memories?day=$yesterday&limit=100", corrected.path)
            assertEquals("Bearer $token", corrected.getHeader("Authorization"))

            val previousDay = yesterday.minusDays(1)
            server.enqueue(response(200, page(journalZone = pacific.id, date = previousDay)))
            model.moveDay(-1)
            assertNull(model.records)
            advanceUntilIdle()
            assertEquals(previousDay, model.day)
            assertEquals("/api/v1/memories?day=$previousDay&limit=100", server.takeRequest().path)
            assertFalse(model.isToday)
        }
    }

    @Test
    fun `queue authorization failure locks a loaded day and discard only affects the selected local copy`() = runTest {
        exercise { model, server, outbox ->
            server.enqueue(response(200, page(record())))
            model.refreshJournal()
            advanceUntilIdle()
            val remote = checkNotNull(model.records).single()
            model.startEdit(remote)
            val owner = DeviceConnection(checkNotNull(model.url), token, true)
            val first = QueuedCapture(CaptureDraft(id, captureTime).text(CaptureSource.ANDROID, raw), QueueFailure.AUTH)
            val second = QueuedCapture(CaptureDraft(UUID.randomUUID(), captureTime).text(CaptureSource.ANDROID, "Another pending entry"))
            outbox.publish(owner, QueueSnapshot(listOf(first, second)))
            advanceUntilIdle()
            assertNull(model.records)
            assertNull(model.edit)
            assertEquals(JournalProblem.AUTH, model.journalProblem)
            assertEquals(listOf(first, second), model.pending)

            model.discardPending(first.payload.id, model.connectionVersion)
            advanceUntilIdle()
            assertEquals(listOf(second), model.pending)
            assertEquals("Pending copy discarded.", model.queueStatus)
            assertEquals(1, server.requestCount)

            server.enqueue(response(200, page(record())))
            model.refreshJournal()
            advanceUntilIdle()
            assertEquals(remote, model.records?.single())
            assertNull(model.journalProblem)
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
            assertEquals(raw, model.pending.single().payload.originalText)
            model.saveConnection(url, foreignToken)
            advanceUntilIdle()
            assertTrue(model.pending.isEmpty())
            val replacement = token.substringBeforeLast('.') + "." + "y".repeat(43)
            model.saveConnection(url, replacement)
            advanceUntilIdle()
            assertEquals(raw, model.pending.single().payload.originalText)
            model.forgetConnection()
            advanceUntilIdle()
            assertTrue(model.pending.isEmpty())
        }
    }

    @Test
    fun `first journal GET recovers from a disconnected response within one refresh`() = runTest {
        exercise { model, server, _ ->
            server.enqueue(disconnect())
            server.enqueue(response(200, page(record())))

            model.refreshJournal()
            advanceUntilIdle()

            assertEquals(2, server.requestCount)
            assertEquals(id, model.records?.single()?.id)
            assertNull(model.journalProblem)
            assertFalse(model.busy)
            repeat(2) {
                val request = server.takeRequest()
                assertEquals("GET", request.method)
                assertEquals(dayPath, request.path)
            }
        }
    }

    @Test
    fun `two broken journal responses keep same connection records and show a refresh error`() = runTest {
        exercise { model, server, _ ->
            server.enqueue(response(200, page(record())))
            model.refreshJournal()
            advanceUntilIdle()
            val previous = checkNotNull(model.records)

            repeat(2) { server.enqueue(disconnect()) }
            model.refreshJournal()
            advanceUntilIdle()
            assertEquals(3, server.requestCount)
            assertEquals(previous, model.records)
            assertEquals(JournalProblem.OFFLINE, model.journalProblem)
            assertFalse(model.busy)

            server.enqueue(response(200, page()))
            model.refreshJournal()
            advanceUntilIdle()
            assertEquals(4, server.requestCount)
            assertTrue(checkNotNull(model.records).isEmpty())
            assertNull(model.journalProblem)
        }
    }

    @Test
    fun `leaving Today cancels the scheduled retry before changing credentials`() = runTest {
        exercise { model, server, _ ->
            server.enqueue(response(200, page(record())))
            model.refreshJournal()
            advanceUntilIdle()
            assertEquals(id, model.records?.single()?.id)

            server.enqueue(disconnect())
            server.enqueue(response(200, page()))
            model.refreshJournal()
            runCurrent()
            assertEquals(2, server.requestCount)
            assertTrue(model.journalLoading)
            model.closeJournal()
            advanceUntilIdle()
            assertEquals(2, server.requestCount)
            assertFalse(model.journalLoading)

            model.saveConnection(checkNotNull(model.url), foreignToken)
            advanceUntilIdle()
            assertNull(model.records)
            assertNull(model.journalProblem)
            model.refreshJournal()
            advanceUntilIdle()
            assertEquals(3, server.requestCount)
            assertTrue(checkNotNull(model.records).isEmpty())
        }
    }

    @Test
    fun `invalid responses are not retried and an auth rejection clears previous records`() = runTest {
        exercise { model, server, _ ->
            server.enqueue(response(200, page(record())))
            model.refreshJournal()
            advanceUntilIdle()

            server.enqueue(response(200, "invalid JSON"))
            model.refreshJournal()
            advanceUntilIdle()
            assertEquals(2, server.requestCount)
            assertEquals(id, model.records?.single()?.id)
            assertEquals(JournalProblem.UNVERIFIED, model.journalProblem)

            server.enqueue(response(422, """{"detail":"invalid_request"}"""))
            model.refreshJournal()
            advanceUntilIdle()
            assertEquals(3, server.requestCount)
            assertEquals(id, model.records?.single()?.id)

            server.enqueue(response(401, """{"detail":"unauthorized"}"""))
            model.refreshJournal()
            advanceUntilIdle()
            assertEquals(4, server.requestCount)
            assertNull(model.records)
            assertNull(model.edit)
            assertEquals(JournalProblem.AUTH, model.journalProblem)

            server.enqueue(response(403, """{"detail":"insufficient_scope"}"""))
            model.refreshJournal()
            advanceUntilIdle()
            assertEquals(5, server.requestCount)
            assertNull(model.records)
            assertEquals(JournalProblem.AUTH, model.journalProblem)
        }
    }

    @Test
    fun `revision keeps the original, retries with the same ID after a lost reply and reports stale versions`() = runTest {
        exercise { model, server, _ ->
            server.enqueue(response(200, page(record(note = "Kept note"))))
            model.refreshJournal()
            advanceUntilIdle()
            val original = checkNotNull(model.records).single()
            model.startEdit(original)
            assertEquals(raw, model.edit?.text)
            model.changeEdit("Edited")
            server.enqueue(disconnect())
            server.enqueue(response(404, """{"detail":"revision_not_found"}"""))
            model.saveEdit(original)
            advanceUntilIdle()
            assertEquals(3, server.requestCount)
            assertEquals("Edited", model.edit?.text)
            assertEquals(original, model.records?.single())
            assertEquals("Could not reach the API. Check your connection and try again.", model.editError)

            assertEquals("GET", server.takeRequest().method)
            val firstWrite = server.takeRequest()
            assertEquals("/api/v1/memories/$id/revisions", firstWrite.path)
            val body = Json.parseToJsonElement(firstWrite.body.readUtf8()).jsonObject
            assertEquals(setOf("id", "expected_version", "text", "note"), body.keys)
            assertEquals(listOf("0", "Edited", "Kept note"), listOf("expected_version", "text", "note").map { body.getValue(it).jsonPrimitive.content })
            val revisionId = body.getValue("id").jsonPrimitive.content
            assertEquals("/api/v1/memories/$id/revisions/$revisionId", server.takeRequest().path)

            server.enqueue(response(201, revision(revisionId, "Edited", "Kept note")))
            model.saveEdit(original)
            advanceUntilIdle()
            assertNull(model.edit)
            val updated = checkNotNull(model.records).single()
            assertEquals(listOf("Edited", raw, "Kept note"), listOf(updated.displayText, updated.original, updated.currentNote))
            assertEquals(1L, updated.version)
            val retry = server.takeRequest()
            assertEquals(firstWrite.path, retry.path)
            assertEquals(revisionId, Json.parseToJsonElement(retry.body.readUtf8()).jsonObject.getValue("id").jsonPrimitive.content)

            model.startEdit(updated)
            model.changeEdit("Stale")
            server.enqueue(response(409, """{"detail":"revision_conflict"}"""))
            server.enqueue(response(404, """{"detail":"revision_not_found"}"""))
            model.saveEdit(updated)
            advanceUntilIdle()
            assertEquals("This entry changed elsewhere. Refresh to load the latest version.", model.editError)
            assertEquals("Stale", model.edit?.text)
            assertEquals(updated, model.records?.single())
        }
    }

    @Test
    fun `day rows replace pending duplicates and sort by capture instant then UUID`() {
        val latest = item("00000000-0000-0000-0000-000000000002", captureTime)
        val tie = item("00000000-0000-0000-0000-000000000001", captureTime)
        val earlier = item("00000000-0000-0000-0000-000000000003", captureTime.minusSeconds(1))
            .copy(receivedAt = captureTime.plusSeconds(600))
        val pending = QueuedCapture(CaptureDraft(latest.id, captureTime).text(CaptureSource.ANDROID, raw))
        val otherDay = QueuedCapture(CaptureDraft(UUID.randomUUID(), captureTime.minusSeconds(86400)).text(CaptureSource.ANDROID, raw))
        val remote = listOf(latest, tie, earlier)
        val expected = listOf(earlier.id, tie.id, latest.id)
        val entries = timelineEntries(day, defaultJournalZone, remote, listOf(pending, otherDay))
        assertEquals(expected, entries.map { it.id })
        assertEquals(TimelineEntry.Pending(pending), entries.last())
        val acknowledged = timelineEntries(day, defaultJournalZone, remote, listOf(otherDay))
        assertEquals(expected, acknowledged.map { it.id })
        assertEquals(TimelineEntry.Saved(latest), acknowledged.last())
        assertEquals("29 Nov 2026, 14:06", displayTime(captureTime, defaultJournalZone))
    }

    @Test
    fun `capture text validation preserves the contract for whitespace and Unicode`() {
        assertFalse(validText("\u0085\u00a0\u001e"))
        assertFalse(validText("text\ud800"))
        assertTrue(validText("💡".repeat(10_000)))
        assertFalse(validText("💡".repeat(10_001)))
        assertTrue(validText(" a "))
    }

    @Test
    fun `stale media authorization from a replaced token neither locks a valid day nor crosses owners`() = runTest {
        val media = ScopedMediaOutbox()
        exercise(media = media.factory(storage.newFolder())) { model, server, _ ->
            val url = server.url("/api/v1").toString()
            val owner = DeviceConnection(url, token, true)
            val paused = MediaProgress(UUID.randomUUID(), captureTime, MediaState.AUTH_PAUSED, emptyList(), MediaFailure.ACCESS)
            server.enqueue(response(200, page(record())))
            model.openJournal()
            advanceUntilIdle()
            assertEquals(id, model.records?.single()?.id)
            // A rejection observed under the bound token locks the day.
            media.flow(owner).value = MediaSnapshot(listOf(paused))
            advanceUntilIdle()
            assertEquals(JournalProblem.AUTH, model.journalProblem)
            assertNull(model.records)

            val replacement = token.substringBeforeLast('.') + "." + "y".repeat(43)
            server.enqueue(response(200, page(record())))
            model.saveConnection(url, replacement)
            advanceUntilIdle()
            assertNull(model.journalProblem)
            assertEquals(id, model.records?.single()?.id)
            assertEquals(listOf(paused), model.media!!.snapshot.jobs)

            server.enqueue(response(200, page()))
            model.saveConnection(url, foreignToken)
            advanceUntilIdle()
            assertTrue(model.media!!.snapshot.jobs.isEmpty())
            server.enqueue(response(200, page(record())))
            model.saveConnection(url, replacement)
            advanceUntilIdle()
            assertEquals(listOf(paused), model.media!!.snapshot.jobs)
            assertNull(model.journalProblem)

            media.flow(owner).value = MediaSnapshot(listOf(paused.copy(state = MediaState.UPLOADING, failure = null)))
            advanceUntilIdle()
            media.flow(owner).value = MediaSnapshot(listOf(paused))
            advanceUntilIdle()
            assertEquals(JournalProblem.AUTH, model.journalProblem)
            assertNull(model.records)
        }
    }

    @Test
    fun `a valid replacement token restores Today while a stale text rejection stays recoverable`() = runTest {
        exercise { model, server, outbox ->
            val url = server.url("/api/v1").toString()
            val owner = DeviceConnection(url, token, true)
            val rejected = QueuedCapture(CaptureDraft(id, captureTime).text(CaptureSource.ANDROID, raw), QueueFailure.AUTH)
            outbox.publish(owner, QueueSnapshot(listOf(rejected)))
            advanceUntilIdle()
            assertEquals(JournalProblem.AUTH, model.journalProblem)
            server.enqueue(response(401))
            model.openJournal()
            advanceUntilIdle()
            assertEquals(JournalProblem.AUTH, model.journalProblem)

            server.enqueue(response(200, page(record())))
            model.saveConnection(url, token.substringBeforeLast('.') + "." + "y".repeat(43))
            advanceUntilIdle()
            assertNull(model.journalProblem)
            assertEquals(id, model.records?.single()?.id)
            assertEquals(listOf(rejected), model.pending)
        }
    }

    @Test
    fun `an unreadable saved connection still recovers the media review and a pending camera result`() = runTest {
        val root = storage.newFolder()
        val drafts = MediaDraftStore(root)
        val identity = CaptureDraft(UUID.randomUUID(), captureTime)
        val asset = UUID.randomUUID()
        val pending = MediaDraft(identity, asset, DeviceConnection("http://127.0.0.1:1/api/v1", token, true).scope,
            CaptureMedium.PHOTO, MediaPhase.CAMERA)
        drafts.create(pending)
        drafts.source(pending).writeBytes(byteArrayOf(1, 2, 3))
        val media = ScopedMediaOutbox()
        exercise(media = media.factory(root, valid = "image/png"), failLoad = true) { model, server, _ ->
            assertEquals("Could not read the saved connection. Enter it again.", model.settingsStatus)
            val capture = model.media!!
            assertEquals(pending, capture.draft)
            assertTrue(capture.locked)
            capture.cameraResult(identity.id, true)
            advanceUntilIdle()
            assertEquals(MediaPhase.REVIEW, capture.draft!!.phase)
            assertTrue(capture.locked)
            assertNull(capture.file)
            assertEquals(0, server.requestCount)
            model.saveConnection("http://127.0.0.1:1/api/v1", token)
            advanceUntilIdle()
            assertFalse(capture.locked)
            assertTrue(capture.file!!.readBytes().contentEquals(byteArrayOf(1, 2, 3)))
            assertEquals(identity, capture.draft!!.identity)
        }
    }

    @Test
    fun `confirmed delete removes the entry only after the server confirms and failures keep it`() = runTest {
        exercise { model, server, _ ->
            server.enqueue(response(200, page(record())))
            model.openJournal()
            advanceUntilIdle()
            val entry = checkNotNull(model.records).single()
            server.enqueue(disconnect())
            var closed = 0
            model.deleteRecord(entry) { closed++ }
            advanceUntilIdle()
            assertEquals(entry, model.records?.single())
            assertEquals(0, closed)
            assertTrue(model.deleteError.orEmpty().startsWith("Could not confirm the deletion"))
            server.takeRequest()

            server.enqueue(response(204))
            model.deleteRecord(entry) { closed++ }
            advanceUntilIdle()
            val request = server.takeRequest()
            assertEquals("DELETE", request.method)
            assertEquals("/api/v1/memories/$id", request.path)
            assertEquals(1, closed)
            assertTrue(model.records!!.isEmpty())
            assertNull(model.deleteError)
            assertEquals("Entry deleted from Daymote.", model.journalNotice)
        }
    }

    @Test
    fun `a denied delete locks the day and an entry outside the loaded day is never deleted`() = runTest {
        exercise { model, server, _ ->
            server.enqueue(response(200, page(record())))
            model.openJournal()
            advanceUntilIdle()
            val entry = checkNotNull(model.records).single()
            model.deleteRecord(entry.copy(id = UUID.randomUUID())) {}
            advanceUntilIdle()
            assertEquals(1, server.requestCount)
            server.enqueue(response(403, """{"detail":"insufficient_scope"}"""))
            model.deleteRecord(entry) {}
            advanceUntilIdle()
            assertEquals(JournalProblem.AUTH, model.journalProblem)
            assertNull(model.records)
            assertTrue(model.deleteError.orEmpty().contains("denied"))
        }
    }

    @Test
    fun `server media reads use the current connection and stop after it changes`() = runTest {
        exercise { model, server, _ ->
            val photoId = UUID.randomUUID()
            val videoId = UUID.randomUUID()
            val media = record().replace("\"assets\":[]", "\"assets\":[" +
                "{\"id\":\"$photoId\",\"kind\":\"image\",\"display_filename\":\"p.png\",\"mime_type\":\"image/png\",\"size_bytes\":4,\"media_timestamp\":null,\"state\":\"ready\"}," +
                "{\"id\":\"$videoId\",\"kind\":\"video\",\"display_filename\":\"v.mp4\",\"mime_type\":\"video/mp4\",\"size_bytes\":10,\"media_timestamp\":null,\"state\":\"ready\"}]")
                .replace("\"capture_method\":\"text\"", "\"capture_method\":\"media_import\"")
            server.enqueue(response(200, page(media)))
            model.openJournal()
            advanceUntilIdle()
            val entry = checkNotNull(model.records).single()
            server.takeRequest()
            assertEquals("Photo · Video (2 attachments)", attachmentSummary(entry))
            val (photo, video) = entry.assets

            server.enqueue(MockResponse().setResponseCode(206).setHeader("Content-Type", "image/png")
                .setHeader("Content-Range", "bytes 0-3/4").setBody(okio.Buffer().write(byteArrayOf(-119, 80, 78, 71))))
            assertEquals(4, model.loadImage(entry, photo)?.size)
            val image = server.takeRequest()
            assertEquals("bytes=0-3", image.getHeader("Range"))
            assertEquals("Bearer $token", image.getHeader("Authorization"))
            assertNull("Only images load as whole photos", model.loadImage(entry, video))

            val reader = checkNotNull(model.mediaReader(entry, video))
            model.saveConnection(server.url("/api/v1").toString(), foreignToken)
            server.enqueue(response(200, page()))
            advanceUntilIdle()
            val before = server.requestCount
            assertTrue(runCatching { reader.readAt(0, ByteArray(10), 0, 10) }.exceptionOrNull() is IOException)
            assertEquals("A replaced connection sends nothing", before, server.requestCount)
        }
    }

    @Test
    fun `an image read denial locks the day`() = runTest {
        exercise { model, server, _ ->
            val photoId = UUID.randomUUID()
            val media = record().replace("\"assets\":[]", "\"assets\":[{\"id\":\"$photoId\",\"kind\":\"image\"," +
                "\"display_filename\":\"p.png\",\"mime_type\":\"image/png\",\"size_bytes\":4,\"media_timestamp\":null,\"state\":\"ready\"}]")
            server.enqueue(response(200, page(media)))
            model.openJournal()
            advanceUntilIdle()
            val entry = checkNotNull(model.records).single()
            server.enqueue(response(401, """{"detail":"unauthorized"}"""))
            assertNull(model.loadImage(entry, entry.assets.single()))
            assertEquals(JournalProblem.AUTH, model.journalProblem)
        }
    }

    @Test
    fun `local media jobs show as phone-only rows and hide a server copy until acknowledged`() {
        val zone = ZoneId.of("Europe/Istanbul")
        val local = MediaProgress(id, captureTime, MediaState.UPLOADING, emptyList())
        val other = MediaProgress(UUID.randomUUID(), captureTime.plusSeconds(86_400), MediaState.PENDING, emptyList())
        val entries = timelineEntries(day, zone, listOf(item(id.toString(), captureTime)), emptyList(), listOf(local, other))
        assertEquals(listOf(TimelineEntry.PendingMedia(local)), entries)
        assertEquals("Verifying upload", mediaStateLabel(MediaState.UPLOADED))
    }

    /** Media snapshots are keyed by connection scope, as in the shared native queue. */
    private class ScopedMediaOutbox : MediaOutbox {
        private val flows = mutableMapOf<String, MutableStateFlow<MediaSnapshot>>()
        fun flow(connection: DeviceConnection) = flows.getOrPut(connection.scope) { MutableStateFlow(MediaSnapshot(emptyList())) }
        override fun observeMedia(connection: DeviceConnection) = flow(connection)
        override suspend fun enqueueMedia(connection: DeviceConnection, draft: MemoryCreate, inputs: List<MediaInput>) =
            throw IOException("Not used")
        override suspend fun retryMedia(connection: DeviceConnection, id: UUID) = Unit
        override suspend fun cancelMedia(connection: DeviceConnection, id: UUID) = Unit
        override suspend fun discardMedia(connection: DeviceConnection, id: UUID) = Unit
        fun factory(root: File, valid: String? = null): (CoroutineScope) -> MediaCapture = { scope ->
            MediaCapture(MediaDraftStore(root), this, scope, Dispatchers.Main, { _, _ -> valid }, {})
        }
    }

    private suspend fun TestScope.exercise(
        today: (ZoneId) -> LocalDate = { day },
        media: ((CoroutineScope) -> MediaCapture)? = null,
        failLoad: Boolean = false,
        test: suspend TestScope.(MobileWorkspace, MockWebServer, FakeOutbox) -> Unit,
    ) {
        MockWebServer().use { server ->
            val dispatcher = StandardTestDispatcher(testScheduler)
            Dispatchers.setMain(dispatcher)
            val initial = DeviceConnection(server.url("/api/v1").toString(), token, true)
            val store = object : ConnectionStore {
                private var connection: DeviceConnection? = initial
                private var unreadable = failLoad
                override fun load() = if (unreadable) throw IOException("fixture") else connection
                override fun save(connection: DeviceConnection) { this.connection = connection; unreadable = false }
                override fun forget() { connection = null }
            }
            val outbox = FakeOutbox()
            var draftsStarted = 0L
            val model = MobileWorkspace(store, outbox, allowDebugHttp = true, io = dispatcher, beginDraft = {
                val offset = draftsStarted++
                CaptureDraft(UUID(id.mostSignificantBits, id.leastSignificantBits + offset), captureTime.plusSeconds(offset))
            }, today = today, mediaFactory = media)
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

    private fun record(note: String? = null, version: Long = 0, head: String = "null") = """
        {
            "id":"$id", "captured_at":"$captureTime", "received_at":"$captureTime", "capture_method":"text",
            "source":"android", "capture_offset_minutes":null, "capture_zone":null,
            "original_text":${Json.encodeToString(raw)}, "original_transcript":null, "transcript_segments":[],
            "original_note":${note?.let { Json.encodeToString(it) } ?: "null"}, "original_audio_asset_id":null, "assets":[],
            "state":"ready", "version":$version, "current_revision":$head
        }
    """.trimIndent()

    private fun page(vararg items: String, journalZone: String = "Europe/Istanbul", date: LocalDate = day) =
        """{"journal_zone":"$journalZone","from_day":"$date","to_day":"$date","items":[${items.joinToString(",")}],"next_cursor":null}"""

    private fun revision(revisionId: String, text: String, note: String?) = """
        {"id":"$revisionId","kind":"manual","provenance":"owner_manual","input_version":0,"source_revision_id":null,
         "result_version":1,"created_at":"$captureTime","text":${Json.encodeToString(text)},
         "note":${note?.let { Json.encodeToString(it) } ?: "null"}}
    """.trimIndent()

    private fun item(id: String, time: Instant): MemoryRecord =
        MemoryRecord(UUID.fromString(id), time, time, CaptureMethod.TEXT, CaptureSource.ANDROID, originalText = raw, state = "ready", version = 0)

    @Test
    fun `journal projection switch preserves the dirty draft and a refresh cannot rebase it implicitly`() = runTest {
        exercise { model, server, _ ->
            server.enqueue(response(200, page(record(note = "Original note"))))
            model.refreshJournal()
            advanceUntilIdle()
            val before = checkNotNull(model.records).single()
            val selected = model.day
            model.selectJournalView(JournalView.REFINED)
            model.startEdit(before)
            model.changeEdit("Local unsaved draft")
            model.selectJournalView(JournalView.ORIGINAL)
            val accepted = revision(UUID.randomUUID().toString(), "Independently saved", null)
            server.enqueue(response(200, page(record(note = "Original note", version = 1, head = accepted))))
            model.refreshJournal()
            advanceUntilIdle()
            val latest = checkNotNull(model.records).single()
            assertEquals(selected, model.day)
            assertEquals(raw, JournalView.ORIGINAL.text(latest))
            assertEquals("Original note", JournalView.ORIGINAL.note(latest))
            assertEquals("Independently saved", JournalView.REFINED.text(latest))
            assertNull(JournalView.REFINED.note(latest))
            model.selectJournalView(JournalView.REFINED)
            model.saveEdit(latest)
            advanceUntilIdle()
            assertEquals(2, server.requestCount)
            assertEquals(0L, model.edit?.base?.version)
            assertEquals("Local unsaved draft", model.edit?.text)
            model.useLatestEditBase(latest)
            assertEquals(1L, model.edit?.base?.version)
            assertEquals("Local unsaved draft", model.edit?.text)
        }
    }
}
