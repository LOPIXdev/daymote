package dev.lopix.daymote.core

import java.net.ProtocolException
import java.time.Clock
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.UUID
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class CaptureApiTest {
    private val clock = Clock.fixed(Instant.parse("2026-11-28T12:20:00.123456789Z"), ZoneOffset.ofHours(3))
    private val draft = CaptureDraft.begin(clock)
    private val raw = "  A short thought 💡\n"
    private val owner = "a".repeat(32)
    private val token = "dm1.$owner.phone.${"b".repeat(32)}.${"x".repeat(43)}"
    private val received = "2026-11-28T12:20:03.004200Z"

    @Test
    fun `draft keeps its UUID and microsecond capture time and labels method and source explicitly`() {
        val first = draft.text(CaptureSource.ANDROID, raw)
        assertEquals(first, draft.text(CaptureSource.ANDROID, raw))
        assertNotEquals(draft.id, CaptureDraft.begin(clock).id)
        assertEquals(4, draft.id.version())
        assertEquals(Instant.parse("2026-11-28T12:20:00.123456Z"), first.capturedAt)
        assertEquals(setOf("id", "capture_method", "source", "captured_at", "original_text"), keys(first))
        assertNull(draft.text(CaptureSource.WEAR, raw, raw).initialReview)
        val spoken = draft.dictation(CaptureSource.WEAR, listOf(raw, "second"), "Reviewed")
        assertEquals(setOf("id", "capture_method", "source", "captured_at", "transcript_segments", "initial_review"), keys(spoken))
        assertEquals("$raw\nsecond", spoken.transcript)
        assertEquals("Reviewed", spoken.displayText)
        assertNull(draft.dictation(CaptureSource.WEAR, listOf(raw, "second"), "$raw\nsecond").initialReview)
        assertThrows(IllegalArgumentException::class.java) { draft.dictation(CaptureSource.WEAR, emptyList()) }
    }

    @Test
    fun `create and retry send the identical canonical payload and accept a replay after a later edit`() {
        MockWebServer().use { server ->
            val payload = draft.dictation(CaptureSource.ANDROID, listOf(raw, " next "), "Reviewed")
            server.enqueue(MockResponse().setResponseCode(201).setBody(record(payload)))
            server.enqueue(MockResponse().setResponseCode(200).setBody(record(payload, version = 2, revisionText = "Later edit")))
            val api = api(server)

            val created = api.create(payload)
            val retried = api.create(payload)
            val initialRequest = server.takeRequest()
            val retryRequest = server.takeRequest()
            assertEquals("POST", initialRequest.method)
            assertEquals("/api/v1/memories", initialRequest.path)
            assertEquals("Bearer $token", initialRequest.getHeader("Authorization"))
            assertEquals("application/json; charset=utf-8", initialRequest.getHeader("Content-Type"))
            val sent = initialRequest.body.readUtf8()
            assertEquals(sent, retryRequest.body.readUtf8())
            val json = Json.parseToJsonElement(sent).jsonObject
            assertEquals(draft.id.toString(), json.getValue("id").jsonPrimitive.content)
            assertEquals("dictation", json.getValue("capture_method").jsonPrimitive.content)
            assertEquals("android", json.getValue("source").jsonPrimitive.content)
            assertEquals("2026-11-28T12:20:00.123456Z", json.getValue("captured_at").jsonPrimitive.content)
            assertEquals(JsonArray(listOf(JsonPrimitive(raw), JsonPrimitive(" next "))), json.getValue("transcript_segments"))
            assertEquals("Reviewed", json.getValue("initial_review").jsonObject.getValue("text").jsonPrimitive.content)
            assertEquals(created, retried)
            assertEquals(CaptureReceipt(draft.id, payload.capturedAt, Instant.parse(received)), created)
        }
    }

    @Test
    fun `day reads follow cursors and revisions carry the note and confirm a lost reply by ID`() {
        MockWebServer().use { server ->
            val payload = draft.text(CaptureSource.WEB, raw)
            val second = draft.copy(id = UUID.randomUUID()).text(CaptureSource.WEB, "Second")
            server.enqueue(MockResponse().setBody(page(listOf(record(payload, note = "Kept note")), "next.page")))
            server.enqueue(MockResponse().setBody(page(listOf(record(second)), null)))
            val api = api(server)
            val journal = api.readJournalDay(LocalDate.parse("2026-11-28"))
            assertEquals("Europe/Istanbul", journal.zone.id)
            val day = journal.items
            assertEquals(listOf(payload.id, second.id), day.map(MemoryRecord::id))
            assertEquals("/api/v1/memories?day=2026-11-28&limit=100", server.takeRequest().path)
            assertEquals("/api/v1/memories?day=2026-11-28&limit=100&cursor=next.page", server.takeRequest().path)

            val current = day.first()
            val revisionId = UUID.randomUUID()
            server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
            server.enqueue(MockResponse().setBody(revision(revisionId, 0, "Edited", "Kept note")))
            val updated = api.revise(current, revisionId, "Edited")
            val write = server.takeRequest()
            assertEquals("/api/v1/memories/${payload.id}/revisions", write.path)
            assertEquals("""{"id":"$revisionId","expected_version":0,"text":"Edited","note":"Kept note"}""", write.body.readUtf8())
            assertEquals("/api/v1/memories/${payload.id}/revisions/$revisionId", server.takeRequest().path)
            assertEquals(Triple(1L, "Edited", raw), Triple(updated.version, updated.displayText, updated.original))

            server.enqueue(MockResponse().setResponseCode(409).setBody("""{"detail":"revision_conflict"}"""))
            server.enqueue(MockResponse().setResponseCode(404).setBody("""{"detail":"revision_not_found"}"""))
            assertEquals("revision_conflict", assertThrows(CaptureApiException::class.java) { api.revise(current, revisionId, "Edited") }.detail)
            val before = server.requestCount
            server.enqueue(MockResponse().setResponseCode(401).setBody("""{"detail":"unauthorized"}"""))
            assertEquals(401, assertThrows(CaptureApiException::class.java) { api.revise(current, revisionId, "Edited") }.status)
            assertEquals(before + 1, server.requestCount)
            server.enqueue(MockResponse().setResponseCode(201).setBody(revision(revisionId, 0, "Different", "Kept note")))
            assertThrows(ProtocolException::class.java) { api.revise(current, revisionId, "Edited") }
            server.enqueue(MockResponse().setBody(page(emptyList(), null, day = "2026-11-27")))
            assertThrows(ProtocolException::class.java) { api.listDay(LocalDate.parse("2026-11-28")) }
        }
    }

    @Test
    fun `journal reads reject invalid and inconsistent zones`() {
        MockWebServer().use { server ->
            val day = LocalDate.parse("2026-11-28")
            val api = api(server)
            server.enqueue(MockResponse().setBody(page(emptyList(), null).replace("Europe/Istanbul", "Invalid/Zone")))
            assertThrows(ProtocolException::class.java) { api.readJournalDay(day) }

            server.enqueue(MockResponse().setBody(page(emptyList(), "next.page")))
            server.enqueue(MockResponse().setBody(page(emptyList(), null).replace("Europe/Istanbul", "UTC")))
            assertThrows(ProtocolException::class.java) { api.readJournalDay(day) }
            assertEquals(3, server.requestCount)
        }
    }

    @Test
    fun `server conflict details remain available and unsafe details are redacted`() {
        MockWebServer().use { server ->
            val codes = listOf("memory_id_conflict", "memory_deleted")
            codes.forEach { detail -> server.enqueue(MockResponse().setResponseCode(409).setBody("""{"detail":"$detail"}""")) }
            server.enqueue(MockResponse().setResponseCode(413).setBody("Content Too Large"))
            server.enqueue(MockResponse().setResponseCode(422).setBody("""{"detail":"media_upload_unavailable"}"""))
            val api = api(server)
            val payload = draft.text(CaptureSource.WEAR, raw, "Reviewed")
            codes.forEach { code ->
                val error = assertThrows(CaptureApiException::class.java) { api.create(payload) }
                assertEquals(409, error.status)
                assertEquals(code, error.detail)
            }
            assertNull(assertThrows(CaptureApiException::class.java) { api.create(payload) }.detail)
            assertEquals("media_upload_unavailable", assertThrows(CaptureApiException::class.java) { api.create(payload) }.detail)
        }
    }

    @Test
    fun `invalid acknowledgements and redirects cannot report a successful capture`() {
        MockWebServer().use { server ->
            val payload = draft.dictation(CaptureSource.ANDROID, listOf(raw, "second"))
            val other = payload.copy(id = UUID.randomUUID())
            for (body in listOf(
                record(other), "{}", record(payload.copy(transcriptSegments = listOf(raw))),
                record(payload).replace("\"state\":\"ready\"", "\"state\":\"pending\""),
                record(payload).replace("\"source\":\"android\"", "\"source\":\"wear\""),
                record(payload.copy(capturedAt = payload.capturedAt.plusNanos(1000))),
            )) {
                server.enqueue(MockResponse().setResponseCode(201).setBody(body))
            }
            server.enqueue(MockResponse().setResponseCode(307).setHeader("Location", "/other"))
            val api = api(server)
            repeat(6) { assertThrows(ProtocolException::class.java) { api.create(payload) } }
            assertEquals(307, assertThrows(CaptureApiException::class.java) { api.create(payload) }.status)
            assertEquals(7, server.requestCount)
            server.enqueue(MockResponse().setResponseCode(201).setBody(record(payload, version = 0)))
            val reviewed = payload.copy(initialReview = InitialReview(text = "Reviewed"))
            assertThrows(ProtocolException::class.java) { api.create(reviewed) }
        }
    }

    @Test
    fun `cleartext requires debug opt-in and a private or loopback destination`() {
        CaptureApiConfig("https://example.test/api/v1", token)
        CaptureApiConfig("http://192.168.1.2:18470/api/v1/", token, allowDebugHttp = true)
        assertThrows(IllegalArgumentException::class.java) {
            CaptureApiConfig("http://192.168.1.2:18470/api/v1", token)
        }
        assertThrows(IllegalArgumentException::class.java) {
            CaptureApiConfig("http://example.test/api/v1", token, allowDebugHttp = true)
        }
        assertThrows(IllegalArgumentException::class.java) {
            CaptureApiConfig("https://example.test/api/v1?unexpected=true", token)
        }
    }

    @Test
    fun `capture only accepts a minimal matching receipt and keeps authorization errors redacted`() {
        MockWebServer().use { server ->
            val captureToken = token.replace(".phone.", ".capture.")
            val api = api(server, captureToken)
            val payload = draft.text(CaptureSource.WEAR, raw)
            fun receipt(id: UUID) =
                """{"id":"$id","captured_at":"${payload.capturedAt}","received_at":"$received"}"""
            server.enqueue(MockResponse().setResponseCode(201).setBody(receipt(payload.id)))
            server.enqueue(MockResponse().setResponseCode(200).setBody(receipt(UUID.randomUUID())))
            server.enqueue(MockResponse().setResponseCode(401).setBody("""{"detail":"unauthorized"}"""))
            server.enqueue(MockResponse().setResponseCode(403).setBody("""{"detail":"$captureToken"}"""))
            assertEquals(payload.id, api.create(payload).id)
            assertThrows(ProtocolException::class.java) { api.create(payload) }
            assertEquals(401, assertThrows(CaptureApiException::class.java) { api.create(payload) }.status)
            val denied = assertThrows(CaptureApiException::class.java) { api.listDay(LocalDate.parse("2026-11-28")) }
            assertEquals(403, denied.status)
            assertEquals(null, denied.detail)
            assertEquals("Bearer $captureToken", server.takeRequest().getHeader("Authorization"))
        }
    }

    private fun api(server: MockWebServer, credential: String = token): CaptureApi =
        CaptureApi(CaptureApiConfig(server.url("/api/v1").toString(), credential, allowDebugHttp = true))

    private fun keys(memory: MemoryCreate) = Json.parseToJsonElement(Json.encodeToString(memory)).jsonObject.keys

    private fun record(
        memory: MemoryCreate, version: Int = if (memory.initialReview != null) 1 else 0,
        revisionText: String? = memory.initialReview?.text, note: String? = null,
    ): String {
        val revision = if (version == 0) "null" else revision(UUID.randomUUID(), version - 1, revisionText, null)
        return """
            {"id":"${memory.id}","captured_at":"${memory.capturedAt.toString().removeSuffix("Z").padEnd(26, '0')}Z",
             "received_at":"$received","capture_method":"${memory.captureMethod.name.lowercase()}","source":"${memory.source.name.lowercase()}",
             "capture_offset_minutes":null,"capture_zone":null,"original_text":${quote(memory.originalText)},
             "original_transcript":${quote(memory.transcript)},"transcript_segments":${Json.encodeToString(memory.transcriptSegments)},
             "original_note":${quote(note)},"original_audio_asset_id":null,"assets":[],"state":"ready","version":$version,
             "current_revision":$revision}
        """.trimIndent()
    }

    private fun revision(id: UUID, base: Int, text: String?, note: String?) = """
        {"id":"$id","kind":"manual","provenance":"owner_manual","input_version":$base,"source_revision_id":null,
         "result_version":${base + 1},"created_at":"$received","text":${quote(text)},"note":${quote(note)}}
    """.trimIndent()

    private fun page(items: List<String>, cursor: String?, day: String = "2026-11-28") =
        """{"journal_zone":"Europe/Istanbul","from_day":"$day","to_day":"$day","items":[${items.joinToString(",")}],"next_cursor":${quote(cursor)}}"""

    private fun quote(value: String?) = if (value == null) "null" else Json.encodeToString(value)
}
