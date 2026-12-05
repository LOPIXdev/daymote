package dev.lopix.daymote.core

import java.io.File
import java.security.MessageDigest
import java.time.Instant
import java.time.LocalDate
import java.util.UUID
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * Real HTTP interoperability against a disposable loopback backend started by `tools/kotlin_live_loopback.py`.
 * Skipped in ordinary unit runs. The driver supplies synthetic credentials and a web-created entry through an
 * exchange file and verifies the owner's view of this test's writes afterwards.
 */
class LiveLoopbackTest {
    @Test
    fun `phone finalizes separate photo and AAC recordings with their original metadata`() {
        val exchange = System.getenv("DAYMOTE_LIVE_EXCHANGE")
        assumeTrue("Live loopback is driven by tools/kotlin_live_loopback.py", exchange != null)
        val input = Json.parseToJsonElement(File(exchange!!, "input.json").readText()).jsonObject
        fun text(key: String) = input.getValue(key).jsonPrimitive.content
        val phone = CaptureApi(CaptureApiConfig(text("api"), text("phone_token"), allowDebugHttp = true))
        phone.verifyEnrollment()
        val results = listOf(
            Triple("camera.png", MediaKind.IMAGE, "image/png"),
            Triple("tone.m4a", MediaKind.AUDIO, "audio/mp4"),
        ).map { (filename, kind, type) ->
            val original = File(exchange, filename)
            val digest = MessageDigest.getInstance("SHA-256").digest(original.readBytes()).joinToString("") { "%02x".format(it) }
            val asset = MediaAsset(UUID.randomUUID(), kind, filename, type, original.length(), digest)
            val audio = kind == MediaKind.AUDIO
            val capture = MemoryCreate(UUID.randomUUID(),
                if (audio) CaptureMethod.AUDIO_RECORDING else CaptureMethod.MEDIA_IMPORT,
                CaptureSource.ANDROID, Instant.parse(text("phone_at")),
                originalNote = "Synthetic camera note".takeUnless { audio },
                originalAudioAssetId = asset.id.takeIf { audio }, assets = listOf(asset))
            val cancellation = MediaCancellation()
            phone.declareMedia(capture, cancellation)
            phone.uploadMedia(capture.id, asset, original, cancellation)
            phone.finalizeMedia(capture, cancellation)
            val record = phone.get(capture.id)
            assertEquals(capture.originalNote, record.originalNote)
            assertEquals(asset.id.takeIf { audio }, record.originalAudioAssetId)
            // Authorized range reads return exactly the stored original, also split across ranges.
            val reader = record.assets.single()
            assertEquals(ReaderMediaAsset(asset.id, kind, filename, type, asset.sizeBytes, "ready"), reader)
            val bytes = original.readBytes()
            val middle = (bytes.size / 3).toLong()
            assertTrue(bytes.copyOfRange(middle.toInt(), middle.toInt() + 17).contentEquals(phone.readMediaRange(capture.id, reader, middle, 17)))
            val whole = phone.readMediaRange(capture.id, reader, 0, middle.toInt()) +
                phone.readMediaRange(capture.id, reader, middle, bytes.size)
            assertTrue(bytes.contentEquals(whole))
            assertTrue(bytes.contentEquals(phone.readMedia(capture.id, reader, 16 * 1024 * 1024)))
            JsonObject(mapOf("memory_id" to JsonPrimitive(capture.id.toString()),
                "asset_id" to JsonPrimitive(asset.id.toString()), "fixture" to JsonPrimitive(filename)))
        }
        File(exchange, "phone-media-output.json").writeText(JsonArray(results).toString())

        // The phone's delete grant tombstones a memory; a repeat delete also succeeds and the ID stays deleted.
        val doomed = CaptureDraft(UUID.randomUUID(), Instant.parse(text("phone_at"))).text(CaptureSource.ANDROID, "Phone delete fixture")
        phone.create(doomed)
        phone.delete(doomed.id)
        phone.delete(doomed.id)
        assertEquals(404, assertThrows(CaptureApiException::class.java) { phone.get(doomed.id) }.status)
        assertEquals("memory_deleted", assertThrows(CaptureApiException::class.java) { phone.create(doomed) }.detail)
        File(exchange, "phone-delete-output.json").writeText(JsonObject(mapOf("memory_id" to JsonPrimitive(doomed.id.toString()))).toString())
    }

    @Test
    fun `kotlin streams an original and validates a live finalization receipt`() {
        val exchange = System.getenv("DAYMOTE_LIVE_EXCHANGE")
        assumeTrue("Live loopback is driven by tools/kotlin_live_loopback.py", exchange != null)
        val input = Json.parseToJsonElement(File(exchange!!, "input.json").readText()).jsonObject
        fun text(key: String) = input.getValue(key).jsonPrimitive.content
        val phone = CaptureApi(CaptureApiConfig(text("api"), text("phone_token"), allowDebugHttp = true))
        val capture = CaptureApi(CaptureApiConfig(text("api"), text("capture_token"), allowDebugHttp = true))
        val original = File(exchange, "photo.png")
        val digest = MessageDigest.getInstance("SHA-256").digest(original.readBytes()).joinToString("") { "%02x".format(it) }
        val asset = MediaAsset(UUID.randomUUID(), MediaKind.IMAGE, "fixture.png", "image/png", original.length(), digest)
        val memory = MemoryCreate(UUID.randomUUID(), CaptureMethod.MEDIA_IMPORT, CaptureSource.ANDROID,
            Instant.parse(text("phone_at")), assets = listOf(asset))
        val cancellation = MediaCancellation()
        phone.verifyEnrollment(cancellation)
        assertTrue(phone.declareMedia(memory, cancellation).uploaded.isEmpty())
        val denied = assertThrows(CaptureApiException::class.java) { capture.declareMedia(memory, MediaCancellation()) }
        assertEquals(403 to "upload_not_authorized", denied.status to denied.detail)
        val incomplete = assertThrows(CaptureApiException::class.java) { phone.finalizeMedia(memory, cancellation) }
        assertEquals(409 to "media_incomplete", incomplete.status to incomplete.detail)
        val progress = mutableListOf<Long>()
        phone.uploadMedia(memory.id, asset, original, cancellation, progress::add)
        assertEquals(original.length(), progress.last())
        assertTrue(progress.size > 1 && progress.zipWithNext().all { (a, b) -> a < b })
        phone.uploadMedia(memory.id, asset, original, cancellation)
        assertTrue(phone.declareMedia(memory, cancellation).readyReaderRecord)
        phone.finalizeMedia(memory, cancellation)
        phone.finalizeMedia(memory, MediaCancellation())
        File(exchange, "media-output.json").writeText(JsonObject(mapOf(
            "memory_id" to JsonPrimitive(memory.id.toString()), "asset_id" to JsonPrimitive(asset.id.toString()),
            "sha256" to JsonPrimitive(digest),
        )).toString())
    }

    @Test
    fun `kotlin phone and capture clients share one live store with the web owner`() {
        val exchange = System.getenv("DAYMOTE_LIVE_EXCHANGE")
        assumeTrue("Live loopback is driven by tools/kotlin_live_loopback.py", exchange != null)
        val input = Json.parseToJsonElement(File(exchange!!, "input.json").readText()).jsonObject
        fun text(key: String) = input.getValue(key).jsonPrimitive.content
        val phone = CaptureApi(CaptureApiConfig(text("api"), text("phone_token"), allowDebugHttp = true))
        val capture = CaptureApi(CaptureApiConfig(text("api"), text("capture_token"), allowDebugHttp = true))
        val day = LocalDate.parse(text("day"))
        val web = input.getValue("web_memory").jsonObject
        val webId = UUID.fromString(web.getValue("id").jsonPrimitive.content)
        phone.verifyEnrollment()
        capture.verifyEnrollment()

        // The independent phone client reads the entry the web owner session created, byte for byte.
        val fromPhone = phone.get(webId)
        assertEquals(web.getValue("original_text").jsonPrimitive.content, fromPhone.originalText)
        assertEquals(Triple(CaptureSource.WEB, CaptureMethod.TEXT, web.getValue("received_at").jsonPrimitive.content),
            Triple(fromPhone.source, fromPhone.captureMethod, fromPhone.receivedAt.toString().let { stamp(it) }))
        val journal = phone.readJournalDay(day)
        assertEquals("Europe/Istanbul", journal.zone.id)
        assertTrue(journal.items.any { it == fromPhone })

        // Capture-only creates with exact accepted segments and an idempotent receipt, without any read access.
        val dictation = CaptureDraft(UUID.randomUUID(), Instant.parse(text("capture_at")))
            .dictation(CaptureSource.WEAR, listOf("Watch segment one", "  segment two 💡\n"), "Watch reviewed")
        val receipt = capture.create(dictation)
        assertEquals(receipt, capture.create(dictation))
        for (denied in listOf({ capture.listDay(day) }, { capture.get(webId) }, { capture.get(dictation.id) })) {
            val error = assertThrows(CaptureApiException::class.java) { denied() }
            assertEquals(403 to "insufficient_scope", error.status to error.detail)
        }
        val conflict = assertThrows(CaptureApiException::class.java) {
            capture.create(dictation.copy(transcriptSegments = listOf("Changed")))
        }
        assertEquals(409 to "memory_id_conflict", conflict.status to conflict.detail)

        // The phone sees the capture-only entry, revises with an expected version, and a stale write conflicts.
        val captured = phone.get(dictation.id)
        assertTrue(captured.acknowledges(dictation))
        assertEquals("Watch segment one\n  segment two 💡\n", captured.originalTranscript)
        val typed = CaptureDraft(UUID.randomUUID(), Instant.parse(text("phone_at"))).text(CaptureSource.ANDROID, "  Phone original\r\n", "Phone reviewed")
        val phoneReceipt = phone.create(typed)
        assertEquals(phoneReceipt, phone.create(typed))
        val before = phone.get(typed.id)
        assertEquals(1L, before.version)
        val revised = phone.revise(before, UUID.randomUUID(), "Phone revision")
        assertEquals(2L to "  Phone original\r\n", revised.version to revised.original)
        assertEquals(revised, phone.get(typed.id))
        val stale = assertThrows(CaptureApiException::class.java) { phone.revise(before, UUID.randomUUID(), "Stale") }
        assertEquals(409 to "revision_conflict", stale.status to stale.detail)
        assertNull(phone.listDay(day).firstOrNull { it.id == dictation.id }?.currentRevision?.text?.takeIf { it != "Watch reviewed" })

        File(exchange, "output.json").writeText(JsonObject(mapOf(
            "capture_id" to JsonPrimitive(dictation.id.toString()),
            "capture_received_at" to JsonPrimitive(stamp(receipt.receivedAt.toString())),
            "phone_id" to JsonPrimitive(typed.id.toString()),
        )).toString())
    }

    @Test
    fun `phone displays a web-accepted AI revision and the original while capture-only cannot read it`() {
        val exchange = System.getenv("DAYMOTE_LIVE_EXCHANGE")
        assumeTrue("Live loopback is driven by tools/kotlin_live_loopback.py", exchange != null)
        val input = Json.parseToJsonElement(File(exchange!!, "input.json").readText()).jsonObject
        fun text(key: String) = input.getValue(key).jsonPrimitive.content
        val phone = CaptureApi(CaptureApiConfig(text("api"), text("phone_token"), allowDebugHttp = true))
        val capture = CaptureApi(CaptureApiConfig(text("api"), text("capture_token"), allowDebugHttp = true))
        val ai = input.getValue("ai_memory").jsonObject
        val id = UUID.fromString(ai.getValue("id").jsonPrimitive.content)
        val original = ai.getValue("original_text").jsonPrimitive.content

        // Native AI actions are out of scope. The phone shows the accepted head and keeps the original separate.
        val record = phone.get(id)
        val revision = record.currentRevision!!
        assertEquals("accepted" to "owner_acceptance", revision.kind to revision.provenance)
        assertEquals(1L to 1L, record.version to revision.resultVersion)
        assertEquals(text("ai_accepted_text"), record.displayText)
        assertEquals(original, record.originalText)
        assertEquals(original, record.original)
        assertNull(record.currentNote)
        assertTrue(phone.readJournalDay(LocalDate.parse(text("day"))).items.any { it == record })
        val denied = assertThrows(CaptureApiException::class.java) { capture.get(id) }
        assertEquals(403 to "insufficient_scope", denied.status to denied.detail)
        File(exchange, "ai-output.json").writeText(JsonObject(mapOf("memory_id" to JsonPrimitive(id.toString()))).toString())
    }

    /** Server UTC stamps always carry six fractional digits. */
    private fun stamp(value: String): String {
        val instant = Instant.parse(value)
        return "%sT%02d:%02d:%02d.%06dZ".format(
            instant.toString().substring(0, 10), instant.atZone(java.time.ZoneOffset.UTC).hour,
            instant.atZone(java.time.ZoneOffset.UTC).minute, instant.atZone(java.time.ZoneOffset.UTC).second, instant.nano / 1000,
        )
    }
}
