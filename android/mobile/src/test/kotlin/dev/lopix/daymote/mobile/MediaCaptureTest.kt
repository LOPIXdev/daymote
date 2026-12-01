package dev.lopix.daymote.mobile

import dev.lopix.daymote.core.CaptureDraft
import dev.lopix.daymote.core.CaptureMethod
import dev.lopix.daymote.core.CaptureSource
import dev.lopix.daymote.core.MemoryCreate
import dev.lopix.daymote.nativecapture.DeviceConnection
import dev.lopix.daymote.nativecapture.MediaFailure
import dev.lopix.daymote.nativecapture.MediaInput
import dev.lopix.daymote.nativecapture.MediaOutbox
import dev.lopix.daymote.nativecapture.MediaProgress
import dev.lopix.daymote.nativecapture.MediaSnapshot
import dev.lopix.daymote.nativecapture.MediaState
import java.io.File
import java.io.IOException
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

@OptIn(ExperimentalCoroutinesApi::class)
class MediaCaptureTest {
    @get:Rule val storage = TemporaryFolder()
    private val owner = connection("a")
    private val foreign = connection("c", "other.invalid")
    private val photo = File("../../backend/tests/fixtures/sp34/photo.png").readBytes()
    private val audio = File("src/androidTest/assets/tone.m4a").readBytes()

    @Test fun cancelledEmptyAndLateCameraResultsLeaveNoReadyDraft() = runTest {
        val fixture = fixture()
        val capture = fixture.capture
        val cancelled = capture.prepare(CaptureMedium.PHOTO)!!
        capture.file!!.writeBytes(photo)
        capture.cameraResult(cancelled.identity.id, false)
        assertNull(capture.draft)
        val next = capture.prepare(CaptureMedium.PHOTO)!!
        capture.cameraResult(cancelled.identity.id, true)
        assertEquals(next, capture.draft)
        capture.cameraResult(next.identity.id, true)
        runCurrent()
        assertNull(capture.draft)
        assertTrue(fixture.outbox.sent.isEmpty())
        assertEquals(2, fixture.revoked.distinct().size)
    }

    @Test fun pendingPhotoRecreationAndScopeIsolationKeepOriginalAndIdentity() = runTest {
        val fixture = fixture()
        val initial = fixture.capture.prepare(CaptureMedium.PHOTO)!!
        fixture.capture.file!!.writeBytes(photo)
        val recovered = fixture.newCapture()
        recovered.cameraResult(initial.identity.id, true)
        recovered.bind(foreign)
        runCurrent()
        assertTrue(recovered.locked)
        assertNull(recovered.file)
        recovered.send()
        assertTrue(fixture.outbox.sent.isEmpty())
        recovered.bind(owner)
        assertArrayEquals(photo, recovered.file!!.readBytes())
        assertEquals(initial.identity, recovered.draft!!.identity)
        assertEquals(initial.asset, recovered.draft!!.asset)
    }

    @Test fun failedStageKeepsOriginalAndRetryUsesTheSameManifest() = runTest {
        val fixture = fixture()
        val capture = fixture.capture
        val initial = capture.prepare(CaptureMedium.PHOTO)!!
        val source = capture.file!!
        source.writeBytes(photo)
        capture.cameraResult(initial.identity.id, true)
        runCurrent()
        capture.changeNote("An optional note")
        fixture.outbox.fail = true
        capture.send()
        runCurrent()
        assertArrayEquals(photo, source.readBytes())
        assertTrue(fixture.outbox.snapshot.value.jobs.isEmpty())
        val recovered = fixture.newCapture()
        recovered.bind(owner)
        recovered.changeNote("Changed")
        fixture.outbox.fail = false
        recovered.send()
        runCurrent()
        val (first, second) = fixture.outbox.sent
        assertEquals(first, second)
        assertEquals(CaptureMethod.MEDIA_IMPORT, second.captureMethod)
        assertEquals("An optional note", second.originalNote)
        assertNull(second.originalText)
        assertEquals(initial.identity.id, second.id)
        assertEquals(initial.identity.capturedAt, second.capturedAt)
        assertEquals(listOf(initial.asset, initial.asset), fixture.outbox.assets)
        assertFalse(source.exists())
        assertEquals(MediaState.PENDING, recovered.snapshot.jobs.single().state)
        fixture.outbox.snapshot.value = MediaSnapshot(emptyList(), recovered.snapshot.jobs.single().copy(state = MediaState.SYNCED))
        runCurrent()
        assertEquals(initial.identity.id, recovered.snapshot.lastSynced?.id)
    }

    @Test fun denialInterruptionAndDuplicateLimitCallbackReleaseAudioOnce() = runTest {
        val fixture = fixture()
        val capture = fixture.capture
        val denied = capture.prepare(CaptureMedium.AUDIO)!!
        val recorder = Recorder(audio)
        capture.microphoneResult(denied.identity.id, false, recorder)
        assertNull(capture.draft)
        assertTrue(capture.status!!.contains("microphone"))
        val next = capture.prepare(CaptureMedium.AUDIO)!!
        capture.microphoneResult(denied.identity.id, true, recorder)
        capture.microphoneResult(next.identity.id, true, recorder)
        capture.microphoneResult(next.identity.id, true, recorder)
        recorder.limit()
        capture.interrupt()
        recorder.limit()
        runCurrent()
        assertEquals(1, recorder.starts)
        assertEquals(1, recorder.stops)
        assertEquals(1, recorder.releases)
        capture.send()
        runCurrent()
        val sent = fixture.outbox.sent.single()
        assertEquals(CaptureMethod.AUDIO_RECORDING, sent.captureMethod)
        assertEquals(next.asset, sent.originalAudioAssetId)
        assertNull(sent.originalNote)
        assertNull(sent.originalTranscript)
        assertTrue(sent.transcriptSegments.isEmpty())
    }

    @Test fun invalidOversizedOrInterruptedSourcesCannotCreateAJob() = runTest {
        val fixture = fixture()
        val capture = fixture.capture
        val oversized = capture.prepare(CaptureMedium.PHOTO)!!
        java.io.RandomAccessFile(capture.file!!, "rw").use { it.setLength(CaptureMedium.PHOTO.kind.maxBytes + 1) }
        capture.cameraResult(oversized.identity.id, true)
        runCurrent()
        assertNull(capture.draft)
        val recording = capture.prepare(CaptureMedium.AUDIO)!!
        val recorder = Recorder(byteArrayOf(1, 2, 3))
        capture.microphoneResult(recording.identity.id, true, recorder)
        capture.interrupt()
        runCurrent()
        capture.send()
        assertEquals(1, recorder.releases)
        assertNull(capture.draft)
        assertTrue(fixture.outbox.sent.isEmpty())
    }

    @Test fun storagePressureRefusesCaptureBeforeAnyFileOrIdentityIsKept() = runTest {
        val fixture = fixture(free = MediaDraftStore.MIN_FREE_BYTES - 1)
        assertNull(fixture.capture.prepare(CaptureMedium.PHOTO))
        assertNull(fixture.capture.draft)
        assertTrue(fixture.capture.status!!.contains("storage"))
        assertTrue(fixture.root.walkTopDown().none { it.isFile })
        assertNull(fixture.newCapture().apply { bind(owner) }.draft)
    }

    @Test fun recorderStartFailureAndUnavailableCameraReleaseTheirPrivateFiles() = runTest {
        val fixture = fixture()
        val capture = fixture.capture
        val audioDraft = capture.prepare(CaptureMedium.AUDIO)!!
        val broken = Recorder(audio, startError = IllegalStateException("fixture"))
        capture.microphoneResult(audioDraft.identity.id, true, broken)
        assertNull(capture.draft)
        assertEquals("Could not start audio recording.", capture.status)
        assertEquals(1, broken.releases)
        assertNull(capture.recordingMillis())
        val photoDraft = capture.prepare(CaptureMedium.PHOTO)!!
        capture.launchFailed("No camera app is available.")
        assertNull(capture.draft)
        assertEquals("No camera app is available.", capture.status)
        assertEquals(listOf(fixture.store.source(photoDraft)), fixture.revoked)
        assertTrue(fixture.root.walkTopDown().none { it.isFile })
        assertTrue(fixture.outbox.sent.isEmpty())
    }

    @Test fun recorderElapsedTimeFollowsTheMonotonicClockAndStopsWithTheRecording() = runTest {
        val fixture = fixture()
        val capture = fixture.capture
        val draft = capture.prepare(CaptureMedium.AUDIO)!!
        assertNull(capture.recordingMillis())
        fixture.clock = 10_000
        capture.microphoneResult(draft.identity.id, true, Recorder(audio))
        fixture.clock = 75_400
        assertEquals(65_400L, capture.recordingMillis())
        capture.finishAudio()
        assertNull(capture.recordingMillis())
        runCurrent()
        assertEquals(MediaPhase.REVIEW, capture.draft!!.phase)
    }

    @Test fun crashAfterDurableEnqueueRecoversOnceWithoutAFalseSynced() = runTest {
        val fixture = fixture()
        val capture = fixture.capture
        val audioDraft = capture.prepare(CaptureMedium.AUDIO)!!
        capture.microphoneResult(audioDraft.identity.id, true, Recorder(audio))
        capture.finishAudio()
        runCurrent()
        capture.changeNote("Audio note")
        // The outbox commits the job, then the process dies before the review copy is released.
        fixture.outbox.loseReplyAfterCommit = true
        fixture.outbox.hideJobs = true
        capture.send()
        runCurrent()
        capture.bind(null)
        val source = fixture.store.source(audioDraft)
        assertArrayEquals(audio, source.readBytes())
        assertEquals(1, fixture.outbox.jobs.size)
        fixture.outbox.snapshot.value = MediaSnapshot(fixture.outbox.jobs.toList())

        val recovered = fixture.newCapture()
        recovered.bind(owner)
        runCurrent()
        assertNull(recovered.draft)
        assertFalse(source.exists())
        assertEquals("Saved on device.", recovered.status)
        assertEquals(1, fixture.outbox.sent.size)
        val job = fixture.outbox.jobs.single()
        assertEquals(audioDraft.identity.id, job.id)
        assertEquals(CaptureMethod.AUDIO_RECORDING, fixture.outbox.sent.single().captureMethod)
        assertEquals("Audio note", fixture.outbox.sent.single().originalNote)
        assertEquals(audioDraft.asset, fixture.outbox.sent.single().originalAudioAssetId)
        assertNull(recovered.snapshot.lastSynced)

        // An unconfirmed finalization keeps the job visible and never becomes Synced.
        fixture.outbox.snapshot.value = MediaSnapshot(listOf(job.copy(state = MediaState.RETRYABLE, failure = MediaFailure.UNCONFIRMED)))
        runCurrent()
        assertNull(recovered.snapshot.lastSynced)
        assertEquals(MediaFailure.UNCONFIRMED, recovered.snapshot.jobs.single().failure)
    }

    @Test fun retrySendAfterACommittedJobReusesTheIdentityAndAddsNoJob() = runTest {
        val fixture = fixture()
        val capture = fixture.capture
        val initial = capture.prepare(CaptureMedium.PHOTO)!!
        capture.file!!.writeBytes(photo)
        capture.cameraResult(initial.identity.id, true)
        runCurrent()
        fixture.outbox.loseReplyAfterCommit = true
        fixture.outbox.hideJobs = true
        capture.send()
        runCurrent()
        assertNotNull(capture.draft!!.sendNote)
        fixture.outbox.loseReplyAfterCommit = false
        capture.send()
        runCurrent()
        assertNull(capture.draft)
        assertEquals(listOf(initial.identity.id, initial.identity.id), fixture.outbox.sent.map { it.id })
        assertEquals(1, fixture.outbox.jobs.size)
        assertEquals(listOf(initial.asset, initial.asset), fixture.outbox.assets)
    }

    @Test fun recoveredReviewAfterAnAcknowledgedSendIsReleasedOnlyForItsOwnReceipt() = runTest {
        val fixture = fixture()
        val initial = fixture.capture.prepare(CaptureMedium.PHOTO)!!
        fixture.capture.file!!.writeBytes(photo)
        fixture.capture.cameraResult(initial.identity.id, true)
        runCurrent()
        fixture.outbox.fail = true
        fixture.capture.send()
        runCurrent()
        val source = fixture.store.source(initial)
        val other = MediaProgress(UUID.randomUUID(), initial.identity.capturedAt, MediaState.SYNCED, emptyList())
        fixture.outbox.snapshot.value = MediaSnapshot(emptyList(), other)
        val recovered = fixture.newCapture().apply { bind(owner) }
        runCurrent()
        assertTrue(source.exists())
        assertEquals(initial.identity.id, recovered.draft!!.identity.id)
        fixture.outbox.snapshot.value = MediaSnapshot(emptyList(), other.copy(id = initial.identity.id))
        runCurrent()
        assertNull(recovered.draft)
        assertFalse(source.exists())
    }

    @Test fun onlyAnAuthorizationPauseObservedUnderTheBoundConnectionIsReported() = runTest {
        val fixture = fixture()
        val paused = MediaProgress(UUID.randomUUID(), Instant.EPOCH, MediaState.AUTH_PAUSED, emptyList(), MediaFailure.ACCESS)
        fixture.outbox.snapshot.value = MediaSnapshot(listOf(paused))
        var reports = 0
        val capture = fixture.newCapture().apply { onAuthorizationPaused = { reports++ } }
        capture.bind(owner)
        runCurrent()
        assertEquals(0, reports)
        assertEquals(MediaState.AUTH_PAUSED, capture.snapshot.jobs.single().state)
        fixture.outbox.snapshot.value = MediaSnapshot(listOf(paused.copy(state = MediaState.PENDING, failure = null)))
        runCurrent()
        fixture.outbox.snapshot.value = MediaSnapshot(listOf(paused))
        runCurrent()
        assertEquals(1, reports)
    }

    @Test fun photoOnlyAndAudioOnlyPayloadsKeepMediaWithoutText() {
        val identity = CaptureDraft(UUID.randomUUID(), Instant.parse("2026-11-29T09:20:00.654321Z"))
        val asset = UUID.randomUUID()
        val photoOnly = MediaDraft(identity, asset, "scope", CaptureMedium.PHOTO, MediaPhase.REVIEW, "image/png", "").payload()
        assertEquals(CaptureMethod.MEDIA_IMPORT, photoOnly.captureMethod)
        assertNull(photoOnly.originalNote)
        assertNull(photoOnly.originalAudioAssetId)
        val audioOnly = MediaDraft(identity, asset, "scope", CaptureMedium.AUDIO, MediaPhase.REVIEW, "audio/mp4", "  ").payload()
        assertEquals(CaptureMethod.AUDIO_RECORDING, audioOnly.captureMethod)
        assertEquals(asset, audioOnly.originalAudioAssetId)
        listOf(photoOnly, audioOnly).forEach {
            assertNull(it.originalText)
            assertNull(it.originalTranscript)
            assertTrue(it.transcriptSegments.isEmpty())
            assertEquals(identity.capturedAt, it.capturedAt)
            assertEquals(CaptureSource.ANDROID, it.source)
        }
    }

    @Test fun boundedHeaderReaderRecognizesOnlyIsoMediaFiles() {
        val folder = storage.newFolder()
        fun file(bytes: ByteArray) = File.createTempFile("header", ".bin", folder).apply { writeBytes(bytes) }
        assertTrue(hasIsoFileType(file(audio)))
        assertArrayEquals(audio.copyOf(12), readPrefix(file(audio), 12))
        assertFalse(hasIsoFileType(file(ByteArray(0))))
        assertFalse(hasIsoFileType(file(audio.copyOf(11))))
        assertFalse(hasIsoFileType(file(photo)))
        assertArrayEquals(byteArrayOf(1, 2), readPrefix(file(byteArrayOf(1, 2)), 12))
    }

    private fun TestScope.fixture(free: Long = Long.MAX_VALUE): Fixture = Fixture(this, storage.newFolder(), free)

    private inner class Fixture(private val tests: TestScope, val root: File, free: Long) {
        val outbox = Outbox()
        val revoked = mutableListOf<File>()
        val store = MediaDraftStore(root) { free }
        var clock = 0L
        val capture = newCapture().apply { bind(owner) }
        fun newCapture() = MediaCapture(store, outbox, tests.backgroundScope,
            StandardTestDispatcher(tests.testScheduler), { medium, file ->
                when {
                    medium == CaptureMedium.PHOTO && file.readBytes().contentEquals(photo) -> "image/png"
                    medium == CaptureMedium.AUDIO && file.readBytes().contentEquals(audio) -> "audio/mp4"
                    else -> null
                }
            }, { revoked.add(it) }, elapsed = { clock })
    }

    private class Recorder(private val bytes: ByteArray, private val startError: Exception? = null) : OriginalRecorder {
        lateinit var limit: () -> Unit
        var starts = 0
        var stops = 0
        var releases = 0
        override fun start(file: File, limit: () -> Unit, failure: () -> Unit) {
            starts++
            this.limit = limit
            startError?.let { throw it }
            file.writeBytes(bytes)
        }
        override fun stop() { stops++ }
        override fun release() { releases++ }
    }

    /** Mirrors the shared queue: one job per memory ID, and the job is committed before the call returns. */
    private class Outbox : MediaOutbox {
        val snapshot = MutableStateFlow(MediaSnapshot(emptyList()))
        val sent = mutableListOf<MemoryCreate>()
        val assets = mutableListOf<UUID>()
        val jobs = mutableListOf<MediaProgress>()
        var fail = false
        var loseReplyAfterCommit = false
        var hideJobs = false
        override fun observeMedia(connection: DeviceConnection) = snapshot
        override suspend fun enqueueMedia(connection: DeviceConnection, draft: MemoryCreate, inputs: List<MediaInput>) {
            sent += draft
            assets += inputs.single().id
            assertTrue(inputs.single().open().use { it.read() } >= 0)
            if (fail) throw IOException("fixture")
            if (jobs.none { it.id == draft.id }) jobs += MediaProgress(draft.id, draft.capturedAt, MediaState.PENDING, emptyList())
            if (!hideJobs) snapshot.value = MediaSnapshot(jobs.toList())
            if (loseReplyAfterCommit) throw IOException("reply lost after commit")
        }
        override suspend fun retryMedia(connection: DeviceConnection, id: UUID) = Unit
        override suspend fun cancelMedia(connection: DeviceConnection, id: UUID) = Unit
        override suspend fun discardMedia(connection: DeviceConnection, id: UUID) = Unit
    }

    private fun connection(owner: String, host: String = "example.invalid") =
        DeviceConnection("https://$host/api/v1", "dm1.${owner.repeat(32)}.phone.${"b".repeat(32)}.${"t".repeat(43)}", false)
}
