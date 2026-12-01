package dev.lopix.daymote.core

import java.net.ProtocolException
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class CaptureApiTest {
    private val clock = Clock.fixed(Instant.parse("2026-11-28T12:20:00.123456789Z"), ZoneOffset.ofHours(3))
    private val draft = CaptureDraft.begin(clock)
    private val raw = "  A short thought 💡\n"
    private val owner = "a".repeat(32)
    private val token = "dm1.$owner.phone.${"b".repeat(32)}.${"x".repeat(43)}"

    @Test
    fun `draft keeps its UUID and timezone-aware capture time across payloads`() {
        val first = draft.payload(CaptureSource.ANDROID, InputType.TEXT, raw)
        val second = draft.payload(CaptureSource.ANDROID, InputType.TEXT, raw)
        assertEquals(first, second)
        assertNotEquals(draft.id, CaptureDraft.begin(clock).id)
        assertEquals(4, draft.id.version())
        assertEquals(Instant.parse("2026-11-28T12:20:00.123456Z"), first.capturedAt)
    }

    @Test
    fun `create and retry send identical payload and accept edited text on retry`() {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setResponseCode(201).setBody(record(raw)))
            server.enqueue(MockResponse().setResponseCode(200).setBody(record("Edited")))
            val api = api(server)
            val payload = draft.payload(CaptureSource.WEAR, InputType.VOICE, raw)

            val created = api.create(payload)
            val retried = api.create(payload)
            val initialRequest = server.takeRequest()
            val retryRequest = server.takeRequest()
            assertEquals("POST", initialRequest.method)
            assertEquals("/api/v1/captures", initialRequest.path)
            assertEquals("Bearer $token", initialRequest.getHeader("Authorization"))
            assertEquals("application/json; charset=utf-8", initialRequest.getHeader("Content-Type"))
            val sent = initialRequest.body.readUtf8()
            assertEquals(sent, retryRequest.body.readUtf8())
            val json = Json.parseToJsonElement(sent).jsonObject
            assertEquals(raw, json.getValue("raw_text").jsonPrimitive.content)
            assertEquals(draft.id.toString(), json.getValue("id").jsonPrimitive.content)
            assertEquals("wear", json.getValue("source").jsonPrimitive.content)
            assertEquals("voice", json.getValue("input_type").jsonPrimitive.content)
            assertEquals("2026-11-28T12:20:00.123456Z", json.getValue("captured_at").jsonPrimitive.content)
            assertFalse(json.containsKey("text"))
            assertFalse(json.containsKey("received_at"))
            assertEquals(created, retried)
        }
    }

    @Test
    fun `inbox routes use bearer auth and patch only display text`() {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setBody("[${record(raw)}]"))
            server.enqueue(MockResponse().setBody(record("Edited")))
            assertEquals(draft.id, api(server).list().single().id)
            val currentToken = token.substringBeforeLast('.') + "." + "y".repeat(43)
            assertEquals("Edited", api(server, currentToken).edit(draft.id, "Edited").text)

            val get = server.takeRequest()
            assertEquals("GET", get.method)
            assertEquals("/api/v1/captures", get.path)
            assertEquals("Bearer $token", get.getHeader("Authorization"))
            val patch = server.takeRequest()
            assertEquals("PATCH", patch.method)
            assertEquals("/api/v1/captures/${draft.id}", patch.path)
            assertEquals("Bearer $currentToken", patch.getHeader("Authorization"))
            assertEquals("{\"text\":\"Edited\"}", patch.body.readUtf8())
        }
    }

    @Test
    fun `explicit review text is sent and server conflict details remain available`() {
        MockWebServer().use { server ->
            val codes = listOf("capture_id_conflict", "capture_deleted")
            codes.forEach { detail ->
                server.enqueue(MockResponse().setResponseCode(409).setBody("""{"detail":"$detail"}"""))
            }
            server.enqueue(MockResponse().setResponseCode(413).setBody("Content Too Large"))
            val api = api(server)
            val payload = draft.payload(CaptureSource.WEAR, InputType.VOICE, raw, "Reviewed")

            codes.forEach { code ->
                val error = assertThrows(CaptureApiException::class.java) { api.create(payload) }
                assertEquals(409, error.status)
                assertEquals(code, error.detail)
            }
            val tooLarge = assertThrows(CaptureApiException::class.java) { api.create(payload) }
            assertEquals(413, tooLarge.status)
            assertEquals(null, tooLarge.detail)
            val request = Json.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject
            assertEquals("Reviewed", request.getValue("text").jsonPrimitive.content)
            assertEquals(raw, request.getValue("raw_text").jsonPrimitive.content)
        }
    }

    @Test
    fun `invalid acknowledgements and redirects cannot report a successful capture`() {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setResponseCode(201).setBody(record(raw, UUID.randomUUID())))
            server.enqueue(MockResponse().setResponseCode(201).setBody("{}"))
            server.enqueue(MockResponse().setResponseCode(307).setHeader("Location", "/other"))
            val api = api(server)
            val payload = draft.payload(CaptureSource.WEAR, InputType.VOICE, raw)
            assertThrows(ProtocolException::class.java) { api.create(payload) }
            assertThrows(ProtocolException::class.java) { api.create(payload) }
            assertEquals(307, assertThrows(CaptureApiException::class.java) { api.create(payload) }.status)
            assertEquals(3, server.requestCount)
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
            val payload = draft.payload(CaptureSource.WEAR, InputType.TEXT, raw)
            fun receipt(id: UUID) =
                """{"id":"$id","captured_at":"${payload.capturedAt}","received_at":"${payload.capturedAt}"}"""
            server.enqueue(MockResponse().setResponseCode(201).setBody(receipt(payload.id)))
            server.enqueue(MockResponse().setResponseCode(200).setBody(receipt(UUID.randomUUID())))
            server.enqueue(MockResponse().setResponseCode(401).setBody("""{"detail":"unauthorized"}"""))
            server.enqueue(MockResponse().setResponseCode(403).setBody("""{"detail":"$captureToken"}"""))
            assertEquals(payload.id, api.create(payload).id)
            assertThrows(ProtocolException::class.java) { api.create(payload) }
            assertEquals(401, assertThrows(CaptureApiException::class.java) { api.create(payload) }.status)
            val denied = assertThrows(CaptureApiException::class.java) { api.list() }
            assertEquals(403, denied.status)
            assertEquals(null, denied.detail)
            val sent = server.takeRequest()
            assertEquals("Bearer $captureToken", sent.getHeader("Authorization"))
        }
    }

    private fun api(server: MockWebServer, credential: String = token): CaptureApi =
        CaptureApi(CaptureApiConfig(server.url("/api/v1").toString(), credential, allowDebugHttp = true))

    private fun record(text: String, id: UUID = draft.id): String = """
        {
            "id":"$id",
            "raw_text":${Json.encodeToString(raw)},
            "text":${Json.encodeToString(text)},
            "source":"wear",
            "input_type":"voice",
            "captured_at":"2026-11-28T15:20:00.123456+03:00",
            "received_at":"2026-11-28T12:20:03.004200Z"
        }
    """.trimIndent()
}
