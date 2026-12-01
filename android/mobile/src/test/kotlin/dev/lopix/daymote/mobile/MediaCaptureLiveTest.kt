package dev.lopix.daymote.mobile

import dev.lopix.daymote.core.MemoryCreate
import dev.lopix.daymote.nativecapture.DeviceConnection
import dev.lopix.daymote.nativecapture.MediaInput
import dev.lopix.daymote.nativecapture.MediaOutbox
import dev.lopix.daymote.nativecapture.MediaProgress
import dev.lopix.daymote.nativecapture.MediaSnapshot
import dev.lopix.daymote.nativecapture.MediaState
import java.io.File
import java.util.UUID
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * First half of the live phone media chain, driven by tools/kotlin_live_loopback.py. The real [MediaCapture] and
 * [MediaDraftStore] capture synthetic camera and recorder output and hand each accepted draft to the [MediaOutbox]
 * contract. The handoff records exactly what the shared outbox received; MediaLiveLoopbackTest in :native stages it
 * with the shared MediaFiles and drains it to the disposable API.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class MediaCaptureLiveTest {
    @get:Rule val storage = TemporaryFolder()

    @Test
    fun `phone capture hands photo, AAC, video and imported audio originals with stable identities to the outbox`() = runTest {
        val exchange = System.getenv("DAYMOTE_LIVE_EXCHANGE")
        assumeTrue("Live loopback is driven by tools/kotlin_live_loopback.py", exchange != null)
        val input = Json.parseToJsonElement(File(exchange!!, "input.json").readText()).jsonObject
        val owner = DeviceConnection(input.getValue("api").jsonPrimitive.content,
            input.getValue("phone_token").jsonPrimitive.content, true)
        val handoff = File(exchange, "phone-handoff").apply { check(mkdirs() || isDirectory) }
        val outbox = HandoffOutbox(handoff)
        val root = storage.newFolder()
        // Android decoders are unavailable on the JVM. The shared signature table stands in for ImageDecoder and
        // MediaExtractor; MP4 is resolved by the requested medium instead of by its tracks.
        val capture = MediaCapture(MediaDraftStore(root), outbox, backgroundScope, StandardTestDispatcher(testScheduler), { medium, file ->
            (signatureTypes(readPrefix(file, 64)) intersect medium.kind.mimeTypes).singleOrNull()
        }, {})
        capture.bind(owner)

        val photo = capture.prepare(CaptureMedium.PHOTO)!!
        File(exchange, "camera.png").copyTo(capture.file!!, overwrite = true)
        capture.cameraResult(photo.identity.id, true)
        runCurrent()
        capture.changeNote("Synthetic camera note")
        capture.send()
        runCurrent()
        assertNull(capture.draft)

        val audio = capture.prepare(CaptureMedium.AUDIO)!!
        capture.microphoneResult(audio.identity.id, true, FixtureRecorder(File(exchange, "tone.m4a")))
        capture.finishAudio()
        runCurrent()
        capture.send()
        runCurrent()
        assertNull(capture.draft)

        val video = capture.prepare(CaptureMedium.VIDEO)!!
        File(exchange, "clip.mp4").copyTo(capture.file!!, overwrite = true)
        capture.cameraResult(video.identity.id, true)
        runCurrent()
        capture.send()
        runCurrent()
        assertNull(capture.draft)

        // A picked file with an unknown provider size is copied with a bounded stream before review.
        val imported = capture.prepare(CaptureMedium.AUDIO, import = true)!!
        val picked = File(exchange, "tone.wav")
        capture.importResult(imported.identity.id, MediaSource(null) { picked.inputStream() })
        runCurrent()
        capture.changeNote("Imported audio note")
        capture.send()
        runCurrent()
        assertNull(capture.draft)

        assertEquals(listOf(photo.identity.id, audio.identity.id, video.identity.id, imported.identity.id), outbox.sent.map(MemoryCreate::id))
        assertEquals(listOf(photo.asset, audio.asset, video.asset, imported.asset), outbox.assets)
        assertEquals(photo.identity.capturedAt, outbox.sent[0].capturedAt)
        assertEquals(imported.identity.capturedAt, outbox.sent[3].capturedAt)
        assertTrue("Accepted review copies must be released", root.walkTopDown().none { it.isFile })
        assertEquals("Saved on device.", capture.status)
    }

    private class FixtureRecorder(private val fixture: File) : OriginalRecorder {
        override fun start(file: File, limit: () -> Unit, failure: () -> Unit) { fixture.copyTo(file, overwrite = true) }
        override fun stop() = Unit
        override fun release() = Unit
    }

    /** Writes the received manifest, input metadata and the bytes read through [MediaInput.open]. */
    private class HandoffOutbox(private val directory: File) : MediaOutbox {
        private val snapshot = MutableStateFlow(MediaSnapshot(emptyList()))
        val sent = mutableListOf<MemoryCreate>()
        val assets = mutableListOf<UUID>()
        override fun observeMedia(connection: DeviceConnection) = snapshot
        override suspend fun enqueueMedia(connection: DeviceConnection, draft: MemoryCreate, inputs: List<MediaInput>) {
            val target = File(directory, "%02d-%s".format(sent.size, draft.id)).apply { check(mkdir()) }
            File(target, "memory.json").writeText(Json.encodeToString(MemoryCreate.serializer(), draft))
            File(target, "inputs.json").writeText(JsonArray(inputs.map { media ->
                media.open().use { source -> File(target, media.id.toString()).outputStream().use(source::copyTo) }
                JsonObject(mapOf("id" to JsonPrimitive(media.id.toString()), "kind" to JsonPrimitive(media.kind.name),
                    "filename" to JsonPrimitive(media.filename), "mime" to JsonPrimitive(media.mimeType)))
            }).toString())
            sent += draft
            assets += inputs.map(MediaInput::id)
            snapshot.value = MediaSnapshot(snapshot.value.jobs + MediaProgress(draft.id, draft.capturedAt, MediaState.PENDING, emptyList()))
        }
        override suspend fun retryMedia(connection: DeviceConnection, id: UUID) = Unit
        override suspend fun cancelMedia(connection: DeviceConnection, id: UUID) = Unit
        override suspend fun discardMedia(connection: DeviceConnection, id: UUID) = Unit
    }

}
