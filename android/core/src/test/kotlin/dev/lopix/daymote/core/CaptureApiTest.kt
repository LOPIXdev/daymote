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
            server.enqueue(MockResponse().setResponseCode(404).setBody("""{"detail":"revision_not_found"}"""))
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

    @Test
    fun `media ranges carry the bearer only to the API, accept exactly the requested range and never follow redirects`() {
        MockWebServer().use { server ->
            val memory = UUID.randomUUID()
            val bytes = ByteArray(1000) { (it % 251).toByte() }
            val asset = ReaderMediaAsset(UUID.randomUUID(), MediaKind.VIDEO, "clip.mp4", "video/mp4", bytes.size.toLong(), "ready")
            fun partial(start: Int, end: Int, total: Int = bytes.size, type: String = "video/mp4", body: ByteArray = bytes.copyOfRange(start, end + 1)) =
                MockResponse().setResponseCode(206).setHeader("Content-Type", type)
                    .setHeader("Content-Range", "bytes $start-$end/$total").setBody(okio.Buffer().write(body))
            val api = api(server)
            server.enqueue(partial(100, 355))
            assertEquals(bytes.copyOfRange(100, 356).toList(), api.readMediaRange(memory, asset, 100, 256).toList())
            val first = server.takeRequest()
            assertEquals("GET", first.method)
            assertEquals("/api/v1/memories/$memory/assets/${asset.id}/content", first.path)
            assertEquals("bytes=100-355", first.getHeader("Range"))
            assertEquals("Bearer $token", first.getHeader("Authorization"))
            assertEquals("no-store", first.getHeader("Cache-Control"))

            server.enqueue(partial(900, 999))
            assertEquals(100, api.readMediaRange(memory, asset, 900, 4096).size)
            assertEquals("bytes=900-999", server.takeRequest().getHeader("Range"))
            server.enqueue(partial(0, 999))
            assertEquals(bytes.toList(), api.readMedia(memory, asset, 2048).toList())
            server.takeRequest()

            for (wrong in listOf(partial(0, 99, total = 999), partial(1, 100, body = bytes.copyOfRange(0, 100)),
                partial(0, 99, type = "text/html"),
                MockResponse().setResponseCode(206).setHeader("Content-Type", "video/mp4")
                    .setHeader("Content-Range", "bytes 0-99/1000").setBody(okio.Buffer().write(bytes.copyOfRange(0, 150))),
                MockResponse().setResponseCode(206).setHeader("Content-Type", "video/mp4")
                    .setHeader("Content-Range", "bytes 0-99/1000").setBody(okio.Buffer().write(bytes.copyOfRange(0, 40))),
                MockResponse().setResponseCode(200).setHeader("Content-Type", "video/mp4").setBody(okio.Buffer().write(bytes)))) {
                server.enqueue(wrong)
                val error = assertThrows(java.io.IOException::class.java) { api.readMediaRange(memory, asset, 0, 100) }
                if (error is CaptureApiException) assertEquals(200, error.status)
                server.takeRequest()
            }

            MockWebServer().use { elsewhere ->
                server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", elsewhere.url("/stolen").toString()))
                val redirect = assertThrows(CaptureApiException::class.java) { api.readMediaRange(memory, asset, 0, 10) }
                assertEquals(302, redirect.status)
                server.takeRequest()
                assertEquals(0, elsewhere.requestCount)
            }
            server.enqueue(MockResponse().setResponseCode(404).setBody("""{"detail":"asset_not_found"}"""))
            assertEquals("asset_not_found", assertThrows(CaptureApiException::class.java) { api.readMediaRange(memory, asset, 0, 10) }.detail)
            assertThrows(ProtocolException::class.java) { api.readMedia(memory, asset, 999) }
            assertThrows(IllegalArgumentException::class.java) { api.readMediaRange(memory, asset, 1000, 10) }
        }
    }

    @Test
    fun `a dropped connection gets one range retry while HTTP errors and repeated drops fail`() {
        MockWebServer().use { server ->
            val memory = UUID.randomUUID()
            val bytes = ByteArray(64) { it.toByte() }
            val asset = ReaderMediaAsset(UUID.randomUUID(), MediaKind.AUDIO, "a.m4a", "audio/mp4", bytes.size.toLong(), "ready")
            fun ok() = MockResponse().setResponseCode(206).setHeader("Content-Type", "audio/mp4")
                .setHeader("Content-Range", "bytes 0-63/64").setBody(okio.Buffer().write(bytes))
            fun drop() = MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
            val api = api(server)
            server.enqueue(drop())
            server.enqueue(ok())
            assertEquals(bytes.toList(), api.readMediaRange(memory, asset, 0, 64).toList())
            assertEquals(2, server.requestCount)
            server.enqueue(drop())
            server.enqueue(drop())
            assertThrows(java.io.IOException::class.java) { api.readMediaRange(memory, asset, 0, 64) }
            assertEquals(4, server.requestCount)
            server.enqueue(MockResponse().setResponseCode(503).setBody("""{"detail":"media_upload_unavailable"}"""))
            assertEquals(503, assertThrows(CaptureApiException::class.java) { api.readMediaRange(memory, asset, 0, 64) }.status)
            assertEquals(5, server.requestCount)
        }
    }

    @Test
    fun `phone delete sends an empty DELETE and reports scope denial`() {
        MockWebServer().use { server ->
            val id = UUID.randomUUID()
            val api = api(server)
            server.enqueue(MockResponse().setResponseCode(204))
            api.delete(id)
            val request = server.takeRequest()
            assertEquals("DELETE", request.method)
            assertEquals("/api/v1/memories/$id", request.path)
            assertEquals(0L, request.bodySize)
            server.enqueue(MockResponse().setResponseCode(403).setBody("""{"detail":"insufficient_scope"}"""))
            assertEquals(403, assertThrows(CaptureApiException::class.java) { api.delete(id) }.status)
        }
    }

    @Test
    fun `reader records expose attachment metadata and the original audio reference`() {
        MockWebServer().use { server ->
            val payload = draft.text(CaptureSource.ANDROID, raw)
            val audio = UUID.randomUUID()
            val body = record(payload).replace("\"original_audio_asset_id\":null,\"assets\":[]",
                "\"original_audio_asset_id\":\"$audio\",\"assets\":[{\"id\":\"$audio\",\"kind\":\"audio\",\"display_filename\":\"a.m4a\"," +
                    "\"mime_type\":\"audio/mp4\",\"size_bytes\":2240,\"media_timestamp\":null,\"state\":\"ready\"}]")
            server.enqueue(MockResponse().setResponseCode(200).setBody(body))
            val read = api(server).get(payload.id)
            assertEquals(audio, read.originalAudioAssetId)
            assertEquals(listOf(ReaderMediaAsset(audio, MediaKind.AUDIO, "a.m4a", "audio/mp4", 2240, "ready")), read.assets)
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
