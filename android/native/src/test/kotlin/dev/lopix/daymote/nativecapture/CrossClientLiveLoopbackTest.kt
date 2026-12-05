package dev.lopix.daymote.nativecapture

import dev.lopix.daymote.core.CaptureApiException
import dev.lopix.daymote.core.CaptureDraft
import dev.lopix.daymote.core.CaptureMethod
import dev.lopix.daymote.core.CaptureSource
import dev.lopix.daymote.core.MediaCancellation
import dev.lopix.daymote.core.MediaKind
import dev.lopix.daymote.core.MemoryCreate
import java.io.File
import java.io.IOException
import java.time.Instant
import java.time.LocalDate
import java.util.UUID
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * SP7.1 cross-client integration. Production [drainQueue], [drainMedia], [MediaFiles] staging and the shared Kotlin
 * `CaptureApi` run against the disposable loopback API started by tools/kotlin_live_loopback.py, with credentials
 * the driver issued for this run. The queues are in memory (SQLite and WorkManager are covered by the emulator
 * instrumentation suite). This is JVM code over real HTTP, not a running APK, and the source labels are payload
 * provenance only, not proof of device delivery.
 */
class CrossClientLiveLoopbackTest {
    @get:Rule val temp = TemporaryFolder()

    @Test
    fun `native outboxes, capture-only and an independent phone interoperate on one live journal day`() {
        val exchange = System.getenv("DAYMOTE_LIVE_EXCHANGE")
        assumeTrue("Live loopback is driven by tools/kotlin_live_loopback.py", exchange != null)
        val input = Json.parseToJsonElement(File(exchange!!, "input.json").readText()).jsonObject
        fun text(key: String) = input.getValue(key).jsonPrimitive.content
        val api = text("api")
        val phone = DeviceConnection(api, text("phone_token"), true)
        val independent = DeviceConnection(api, text("phone_b_token"), true).client()
        val capture = DeviceConnection(api, text("capture_token"), true)
        val revoked = DeviceConnection(api, text("revoked_phone_token"), true)
        val expired = DeviceConnection(api, text("expired_phone_token"), true)
        val replacement = DeviceConnection(api, text("replacement_phone_token"), true)
        val foreign = DeviceConnection(api, text("foreign_phone_token"), true)
        val web = input.getValue("integration_web_memory").jsonObject
        val webId = UUID.fromString(web.getValue("id").jsonPrimitive.content)
        val day = LocalDate.parse(text("integration_day"))
        fun at(time: String) = Instant.parse("${day}T$time")
        val queue = ScopedQueue()

        // 1. Phone outbox: a dictation with a stable UUID, a conflicting reuse of the web entry's UUID and a typed
        // entry. The dictation's first create commits on the server, but its acknowledgement is lost.
        val dictation = CaptureDraft(UUID.randomUUID(), at("06:30:00.000001Z"))
            .dictation(CaptureSource.ANDROID, listOf("Native dictation one", "  two ü\n"))
        val conflicting = CaptureDraft(webId, Instant.parse(web.getValue("captured_at").jsonPrimitive.content))
            .text(CaptureSource.ANDROID, "A different payload under the web UUID")
        val typed = CaptureDraft(UUID.randomUUID(), at("07:30:00Z")).text(CaptureSource.ANDROID, "Native typed entry")
        listOf(dictation, conflicting, typed).forEach { queue.enqueue(phone.scope, it) }
        val phoneApi = phone.client()
        var loseReply = true
        assertTrue(drainQueue(queue, phone.scope, { true }, phoneApi::verifyEnrollment) { item ->
            phoneApi.create(item)
            if (item.id == dictation.id && loseReply) {
                loseReply = false
                throw IOException("Simulated lost acknowledgement after the server committed.")
            }
        })
        assertEquals(QueueFailure.NETWORK, queue.row(phone.scope, dictation.id)?.failure)
        val firstReceipt = independent.get(dictation.id).receivedAt

        // The independent phone revises the record before the outbox replays the original payload.
        val revised = independent.revise(independent.get(dictation.id), UUID.randomUUID(), "Independent phone revision")
        assertFalse(drainQueue(queue, phone.scope, { true }, phoneApi::verifyEnrollment) { phoneApi.create(it) })
        // One bad item stays terminal and visible; it never blocks the unrelated entries.
        assertEquals(listOf(conflicting.id to QueueFailure.CONFLICT), queue.pending(phone.scope).map { it.payload.id to it.failure })
        val replayed = independent.get(dictation.id)
        assertEquals(firstReceipt, replayed.receivedAt)
        assertEquals(revised.currentRevision, replayed.currentRevision)
        assertEquals("Native dictation one\n  two ü\n", replayed.originalTranscript)

        // 2. Capture-only outbox on its own device: a text record, acknowledged by the minimal receipt, without any
        // read access. Outbox scopes are per owner and URL, so each simulated device keeps its own store.
        assertEquals(phone.scope, capture.scope)
        val wearQueue = ScopedQueue()
        val wearable = CaptureDraft(UUID.randomUUID(), at("06:45:00.5Z")).text(CaptureSource.WEAR, "Capture-only text record")
        wearQueue.enqueue(capture.scope, wearable)
        assertFalse(drainQueue(wearQueue, capture.scope, { true }, capture.client()::verifyEnrollment) { capture.client().create(it) })
        assertEquals(QueueSnapshot(lastSynced = wearable.id), wearQueue.snapshot(capture.scope))
        for (denied in listOf({ capture.client().get(wearable.id) }, { capture.client().listDay(day) })) {
            assertEquals(403, assertThrows(CaptureApiException::class.java) { denied() }.status)
        }

        // 3. Revoked and expired credentials pause the same owner and URL scope; nothing is sent after the pause.
        // A replacement credential for that scope resumes the retained payload after the explicit retry.
        assertEquals(phone.scope, revoked.scope)
        assertEquals(phone.scope, replacement.scope)
        val afterRevocation = CaptureDraft(UUID.randomUUID(), at("07:40:00Z")).text(CaptureSource.ANDROID, "Queued while revoked")
        queue.enqueue(phone.scope, afterRevocation)
        for (stale in listOf(revoked, expired)) {
            queue.clearAuth(phone.scope)
            assertFalse(drainQueue(queue, phone.scope, { true }, stale.client()::verifyEnrollment) { stale.client().create(it) })
            assertEquals(QueueFailure.AUTH, queue.row(phone.scope, afterRevocation.id)?.failure)
            assertFalse(drainQueue(queue, phone.scope, { true }, { error("Paused") }) { error("Paused") })
        }
        queue.clearAuth(phone.scope)
        assertFalse(drainQueue(queue, phone.scope, { true }, replacement.client()::verifyEnrollment) { replacement.client().create(it) })
        assertNull(queue.row(phone.scope, afterRevocation.id))

        // 4. A credential for another owner, or the same credential at another destination, selects a separate
        // scope. Their rows never reach this owner's journal.
        assertNotEquals(phone.scope, foreign.scope)
        val foreignItem = CaptureDraft(UUID.randomUUID(), at("07:50:00Z")).text(CaptureSource.ANDROID, "Another owner's queue")
        queue.enqueue(foreign.scope, foreignItem)
        assertFalse(drainQueue(queue, foreign.scope, { true }, foreign.client()::verifyEnrollment) { foreign.client().create(it) })
        assertEquals(QueueFailure.AUTH, queue.row(foreign.scope, foreignItem.id)?.failure)
        val elsewhere = DeviceConnection(text("unreachable_api"), text("phone_token"), true)
        assertNotEquals(phone.scope, elsewhere.scope)
        val elsewhereItem = CaptureDraft(UUID.randomUUID(), at("07:55:00Z")).text(CaptureSource.ANDROID, "Other destination")
        queue.enqueue(elsewhere.scope, elsewhereItem)
        assertTrue(drainQueue(queue, elsewhere.scope, { true }, elsewhere.client()::verifyEnrollment) { elsewhere.client().create(it) })
        assertEquals(QueueFailure.NETWORK, queue.row(elsewhere.scope, elsewhereItem.id)?.failure)

        // 5. Media outbox with real fixture bytes.
        val root = temp.newFolder("media")
        val files = MediaFiles(root) {}
        val media = MediaStore(files)
        fun stage(time: String, name: String, kind: MediaKind, mime: String, note: String? = null, open: (() -> java.io.InputStream)? = null): MediaJob {
            val draft = MemoryCreate(UUID.randomUUID(), CaptureMethod.MEDIA_IMPORT, CaptureSource.ANDROID, at(time), originalNote = note)
            val inputs = listOf(MediaInput(UUID.randomUUID(), kind, name, mime, open ?: { File(exchange, name).inputStream() }))
            val (directory, memory) = files.stage(draft, inputs, Long.MAX_VALUE) {}
            return MediaJob(phone.scope, memory, directory).also { media.jobs += it }
        }
        // Failed local staging leaves nothing behind and enqueues nothing.
        assertThrows(IOException::class.java) {
            stage("08:00:00Z", "camera.png", MediaKind.IMAGE, "image/png") { throw IOException("Simulated unreadable source") }
        }
        assertTrue(root.listFiles().orEmpty().isEmpty() && media.jobs.isEmpty())
        val rejected = stage("08:05:00Z", "camera.png", MediaKind.IMAGE, "image/png")
        val withNote = stage("08:10:00Z", "tone.wav", MediaKind.AUDIO, "audio/wav", "Native media note")
        val finalizedEarlier = stage("08:20:00Z", "clip.mp4", MediaKind.VIDEO, "video/mp4")
        // The saved original changes after staging (same size): the server refuses the digest, the job blocks.
        val savedPhoto = files.file(rejected.directory, rejected.memory.assets.single().id)
        val photoBytes = savedPhoto.readBytes()
        savedPhoto.writeBytes(photoBytes.copyOf().also { it[it.size - 1] = (it[it.size - 1].toInt() xor 1).toByte() })
        // The video completed on the server earlier, but the finalize reply was lost on this device.
        val cancellation = MediaCancellation()
        val video = finalizedEarlier.memory.assets.single()
        phoneApi.declareMedia(finalizedEarlier.memory, cancellation)
        phoneApi.uploadMedia(finalizedEarlier.memory.id, video, files.file(finalizedEarlier.directory, video.id), cancellation)
        phoneApi.finalizeMedia(finalizedEarlier.memory, cancellation)

        repeat(6) {
            drainMedia(media, phone.scope, phone.mediaAuthKey, phoneApi, MediaCancellation(), { true }, { true }, {})
        }
        assertEquals(listOf(rejected.memory.id), media.jobs.map { it.memory.id })
        val blocked = media.jobs.single()
        assertEquals(MediaState.BLOCKED to MediaFailure.REJECTED, blocked.state to blocked.failure)
        assertTrue("A blocked original stays local for explicit recovery", savedPhoto.isFile)
        assertEquals(setOf(withNote.memory.id, finalizedEarlier.memory.id), media.synced.map { it.memory.id }.toSet())
        assertEquals(404, assertThrows(CaptureApiException::class.java) { independent.get(rejected.memory.id) }.status)

        // A revoked credential pauses media; the replacement credential resumes it with the same staged original.
        val paused = stage("08:30:00Z", "camera.png", MediaKind.IMAGE, "image/png", "Queued media while revoked")
        media.jobs.remove(blocked)
        drainMedia(media, phone.scope, revoked.mediaAuthKey, revoked.client(), MediaCancellation(), { true }, { true }, {})
        assertEquals(MediaState.AUTH_PAUSED, media.jobs.single().state)
        assertEquals(MediaDrain.DONE, drainMedia(media, phone.scope, revoked.mediaAuthKey, revoked.client(), MediaCancellation(), { true }, { true }, {}))
        drainMedia(media, phone.scope, replacement.mediaAuthKey, replacement.client(), MediaCancellation(), { true }, { true }, {})
        assertTrue(media.jobs.isEmpty())
        assertTrue("Only the blocked original remains staged", root.walkTopDown().filter(File::isFile).toList() == listOf(savedPhoto))

        // 6. The independent phone sees every delivered record once, on the capture day, in capture order.
        val journal = independent.readJournalDay(day)
        val expected = listOf(dictation.id, wearable.id, webId, typed.id, afterRevocation.id, withNote.memory.id,
            finalizedEarlier.memory.id, paused.memory.id)
        assertEquals(expected, journal.items.map { it.id })
        // The conflicting outbox copy never replaced the web original.
        assertEquals(web.getValue("original_text").jsonPrimitive.content, journal.items.single { it.id == webId }.originalText)
        assertEquals(3, media.synced.size)
        for (job in media.synced) {
            val record = journal.items.single { it.id == job.memory.id }
            val reader = record.assets.single()
            val original = File(exchange, job.memory.assets.single().displayFilename).readBytes()
            assertArrayEquals(original, independent.readMedia(record.id, reader, 16 * 1024 * 1024))
            assertEquals(job.memory.originalNote, record.originalNote)
        }

        File(exchange, "integration-output.json").writeText(JsonObject(mapOf(
            "order" to JsonArray(expected.map { JsonPrimitive(it.toString()) }),
            "dictation_id" to JsonPrimitive(dictation.id.toString()),
            "dictation_received_at" to JsonPrimitive(firstReceipt.toString()),
            "revision_id" to JsonPrimitive(revised.currentRevision!!.id.toString()),
            "conflicting_id" to JsonPrimitive(conflicting.id.toString()),
            "blocked_id" to JsonPrimitive(rejected.memory.id.toString()),
            "foreign_id" to JsonPrimitive(foreignItem.id.toString()),
            "elsewhere_id" to JsonPrimitive(elsewhereItem.id.toString()),
            "media" to JsonArray(media.synced.map { job ->
                JsonObject(mapOf("memory_id" to JsonPrimitive(job.memory.id.toString()),
                    "asset_id" to JsonPrimitive(job.memory.assets.single().id.toString()),
                    "fixture" to JsonPrimitive(job.memory.assets.single().displayFilename),
                    "sha256" to JsonPrimitive(job.memory.assets.single().sha256)))
            }),
        )).toString())
    }

    /** Text outbox rows per scope, with the SQLite queue's pause semantics: clearAuth resets AUTH failures only. */
    private class ScopedQueue : QueueStore {
        private val rows = mutableMapOf<String, LinkedHashMap<UUID, QueuedCapture>>()
        private val acknowledged = mutableMapOf<String, UUID>()
        private fun scoped(scope: String) = rows.getOrPut(scope) { linkedMapOf() }
        fun pending(scope: String) = scoped(scope).values.toList()
        fun row(scope: String, id: UUID) = scoped(scope)[id]
        override fun snapshot(scope: String) = QueueSnapshot(pending(scope), acknowledged[scope])
        override fun enqueue(scope: String, capture: MemoryCreate) { scoped(scope)[capture.id] = QueuedCapture(capture) }
        override fun acknowledge(scope: String, id: UUID) { scoped(scope).remove(id); acknowledged[scope] = id }
        override fun fail(scope: String, id: UUID, failure: QueueFailure) {
            scoped(scope)[id] = checkNotNull(scoped(scope)[id]).copy(failure = failure)
        }
        override fun clearAuth(scope: String) {
            scoped(scope).replaceAll { _, row -> if (row.failure == QueueFailure.AUTH) row.copy(failure = null) else row }
        }
        override fun discard(scope: String, ids: List<UUID>) { ids.forEach(scoped(scope)::remove) }
    }

    private class MediaStore(private val files: MediaFiles) : MediaQueueStore {
        val jobs = mutableListOf<MediaJob>()
        val synced = mutableListOf<MediaJob>()
        override fun mediaJobs(scope: String) = jobs.filter { it.scope == scope }
        override fun savedFile(job: MediaJob, asset: UUID): File = files.file(job.directory, asset)
        override fun updateMedia(job: MediaJob) { jobs[jobs.indexOfFirst { it.directory == job.directory }] = job }
        override fun acknowledgeMedia(job: MediaJob) {
            check(jobs.removeIf { it.directory == job.directory })
            synced += job
            files.release(job.directory)
        }
    }
}
