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
    private val video = File("../../backend/tests/fixtures/sp34/clip.mp4").readBytes()
    private val wav = File("../../backend/tests/fixtures/sp34/tone.wav").readBytes()

    @Test fun cameraVideoUsesItsOwnOutputAndActualBytesDecideAcceptance() = runTest {
        val fixture = fixture()
        val capture = fixture.capture
        val draft = capture.prepare(CaptureMedium.VIDEO)!!
        assertEquals(MediaPhase.CAMERA, draft.phase)
        assertEquals("videos", capture.file!!.parentFile!!.name)
        capture.file!!.writeBytes(video)
        capture.cameraResult(draft.identity.id, true)
        runCurrent()
        assertEquals(MediaPhase.REVIEW, capture.draft!!.phase)
        assertEquals("video/mp4", capture.draft!!.mime)
        capture.send()
        runCurrent()
        val sent = fixture.outbox.sent.single()
        assertEquals(CaptureMethod.MEDIA_IMPORT, sent.captureMethod)
        assertNull(sent.originalAudioAssetId)
        assertEquals(draft.identity.capturedAt, sent.capturedAt)
        assertEquals("video.mp4", fixture.outbox.filenames.single())

        // A camera app that ignores the size hint is rejected after capture, never enqueued.
        val oversized = capture.prepare(CaptureMedium.VIDEO)!!
        java.io.RandomAccessFile(capture.file!!, "rw").use { it.setLength(CaptureMedium.VIDEO.kind.maxBytes + 1) }
        capture.cameraResult(oversized.identity.id, true)
        runCurrent()
        assertNull(capture.draft)
        assertEquals("This video is larger than 80 MiB. Choose a smaller file.", capture.status)
        val empty = capture.prepare(CaptureMedium.VIDEO)!!
        capture.cameraResult(empty.identity.id, true)
        runCurrent()
        assertEquals("The video was empty. Try again.", capture.status)
        assertEquals(1, fixture.outbox.sent.size)
        assertTrue(fixture.root.walkTopDown().none { it.isFile && it.name != "draft" })
    }

    @Test fun importCopiesUnknownLengthIntoPrivateStagingAndKeepsTheActionTime() = runTest {
        val fixture = fixture()
        val capture = fixture.capture
        val picked = storage.newFile("provider.wav").apply { writeBytes(wav) }
        val draft = capture.prepare(CaptureMedium.AUDIO, import = true)!!
        assertEquals(MediaPhase.PICKER, draft.phase)
        assertTrue(draft.imported)
        var opened = 0
        capture.importResult(draft.identity.id, MediaSource(null) { opened++; picked.inputStream() })
        assertEquals(MediaPhase.IMPORTING, capture.draft!!.phase)
        runCurrent()
        val review = capture.draft!!
        assertEquals(MediaPhase.REVIEW, review.phase)
        assertEquals("audio/wav", review.mime)
        assertEquals(1, opened)
        assertEquals("imports", capture.file!!.parentFile!!.name)
        assertArrayEquals(wav, capture.file!!.readBytes())
        assertArrayEquals(wav, picked.readBytes())
        capture.changeNote("Imported")
        capture.send()
        runCurrent()
        val sent = fixture.outbox.sent.single()
        assertEquals(CaptureMethod.MEDIA_IMPORT, sent.captureMethod)
        assertNull("An imported file is not a phone recording", sent.originalAudioAssetId)
        assertEquals(draft.identity.capturedAt, sent.capturedAt)
        assertEquals("Imported", sent.originalNote)
        assertEquals("imported-audio.wav", fixture.outbox.filenames.single())
        assertTrue(picked.exists())
    }

    @Test fun oversizedUnknownLengthAndDeclaredOversizeStopWithoutTouchingTheSource() = runTest {
        val fixture = fixture()
        val capture = fixture.capture
        val first = capture.prepare(CaptureMedium.PHOTO, import = true)!!
        var served = 0L
        val endless = object : java.io.InputStream() {
            override fun read() = read(ByteArray(1), 0, 1)
            override fun read(buffer: ByteArray, offset: Int, length: Int): Int { served += length; return length }
        }
        capture.importResult(first.identity.id, MediaSource(null) { endless })
        runCurrent()
        assertNull(capture.draft)
        assertEquals("This photo is larger than 15 MiB. Choose a smaller file.", capture.status)
        assertTrue("The copy stops one buffer past the limit", served <= CaptureMedium.PHOTO.kind.maxBytes + 128 * 1024)
        assertTrue(fixture.root.walkTopDown().none { it.isFile })

        val second = capture.prepare(CaptureMedium.VIDEO, import = true)!!
        capture.importResult(second.identity.id, MediaSource(CaptureMedium.VIDEO.kind.maxBytes + 1) { error("Must not open") })
        assertNull(capture.draft)
        assertEquals("This video is larger than 80 MiB. Choose a smaller file.", capture.status)
        assertTrue(fixture.outbox.sent.isEmpty())
    }

    @Test fun unsupportedProviderErrorCancelAndStorageKeepTheSourceAndReportPrecisely() = runTest {
        val fixture = fixture()
        val capture = fixture.capture
        val heic = byteArrayOf(0, 0, 0, 24) + "ftypheic".toByteArray() + ByteArray(40)
        val source = storage.newFile("picked.heic").apply { writeBytes(heic) }
        val first = capture.prepare(CaptureMedium.PHOTO, import = true)!!
        capture.importResult(first.identity.id, MediaSource(source.length()) { source.inputStream() })
        runCurrent()
        assertEquals("This file is not a supported photo. Use a JPEG, PNG or WebP photo. HEIC photos are not supported.", capture.status)
        assertArrayEquals(heic, source.readBytes())
        val video = capture.prepare(CaptureMedium.VIDEO, import = true)!!
        capture.importResult(video.identity.id, MediaSource(null) { storage.newFile("photo.png").apply { writeBytes(photo) }.inputStream() })
        runCurrent()
        assertTrue(capture.status!!.startsWith("This file is not a supported video."))

        val revoked = capture.prepare(CaptureMedium.AUDIO, import = true)!!
        capture.importResult(revoked.identity.id, MediaSource(null) { throw SecurityException("grant expired") })
        runCurrent()
        assertEquals("Could not read the selected file. Choose it again.", capture.status)

        val cancelled = capture.prepare(CaptureMedium.AUDIO, import = true)!!
        capture.importResult(cancelled.identity.id, null)
        assertNull(capture.draft)
        assertNull(capture.status)

        val stopped = capture.prepare(CaptureMedium.AUDIO, import = true)!!
        val slow = object : java.io.InputStream() {
            override fun read() = 0
            override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
                capture.cancel() // The user taps Cancel import while the copy is running.
                return length
            }
        }
        capture.importResult(stopped.identity.id, MediaSource(null) { slow })
        runCurrent()
        assertNull(capture.draft)
        assertFalse(capture.busy)
        assertTrue(fixture.root.walkTopDown().none { it.isFile })
        assertTrue(fixture.outbox.sent.isEmpty())
    }

    @Test fun importNeedsRoomForTheDeclaredCopy() = runTest {
        val fixture = fixture(free = MediaDraftStore.MIN_FREE_BYTES + 1024)
        val capture = fixture.capture
        val draft = capture.prepare(CaptureMedium.AUDIO, import = true)!!
        capture.importResult(draft.identity.id, MediaSource(4096) { error("Must not open") })
        runCurrent()
        assertEquals("Not enough free storage to copy this file. Free up space and choose it again.", capture.status)
        assertNull(capture.draft)
    }

    @Test fun pickerResultsSurviveRecreationAndAnInterruptedCopyIsExplained() = runTest {
        val fixture = fixture()
        val draft = fixture.capture.prepare(CaptureMedium.PHOTO, import = true)!!
        val recovered = fixture.newCapture()
        val picked = storage.newFile("picked.png").apply { writeBytes(photo) }
        recovered.importResult(draft.identity.id, MediaSource(picked.length()) { picked.inputStream() })
        recovered.bind(owner)
        runCurrent()
        assertEquals(MediaPhase.REVIEW, recovered.draft!!.phase)
        assertEquals(draft.identity, recovered.draft!!.identity)
        recovered.cancel()

        val copying = recovered.prepare(CaptureMedium.PHOTO, import = true)!!
        fixture.store.save(copying.copy(phase = MediaPhase.IMPORTING))
        fixture.store.source(copying).writeBytes(photo.copyOf(20))
        val afterDeath = fixture.newCapture().apply { bind(owner) }
        assertNull(afterDeath.draft)
        assertEquals("The file copy was interrupted. Choose the file again.", afterDeath.status)
        assertTrue(fixture.root.walkTopDown().none { it.isFile })
    }

    @Test fun reviewDraftsWrittenBeforeImportsExistedStillRestore() = runTest {
        val root = storage.newFolder()
        val identity = CaptureDraft(UUID.randomUUID(), Instant.parse("2026-11-29T09:20:00.654321Z"))
        val asset = UUID.randomUUID()
        java.io.DataOutputStream(File(root, "draft").outputStream()).use {
            listOf(identity.id.toString(), identity.capturedAt.toString(), asset.toString(), owner.scope, "AUDIO", "REVIEW", "audio/mp4")
                .forEach(it::writeUTF)
            it.writeBoolean(false)
        }
        File(root, "audio").mkdirs()
        File(File(root, "audio"), asset.toString()).writeBytes(audio)
        val restored = MediaDraftStore(root).restore()!!
        assertFalse(restored.imported)
        assertEquals(MediaPhase.REVIEW, restored.phase)
        assertEquals(CaptureMethod.AUDIO_RECORDING, restored.payload().captureMethod)
    }

    @Test fun signaturesMirrorTheServerAllowlist() {
        fun header(vararg prefix: Int, ascii: String = "") = (prefix.map(Int::toByte).toByteArray() + ascii.toByteArray()).copyOf(64)
        fun ftyp(brand: String) = header(0, 0, 0, 24, ascii = "ftyp$brand")
        assertEquals(setOf("image/jpeg"), signatureTypes(header(0xFF, 0xD8, 0xFF, 0xE0)))
        assertEquals(setOf("image/png"), signatureTypes(photo))
        assertEquals(setOf("image/webp"), signatureTypes(header(ascii = "RIFF\u0000\u0000\u0000\u0000WEBP")))
        assertEquals(setOf("audio/wav"), signatureTypes(wav))
        assertEquals(setOf("audio/ogg"), signatureTypes(header(ascii = "OggS")))
        assertEquals(setOf("audio/webm", "video/webm"), signatureTypes(header(0x1A, 0x45, 0xDF, 0xA3, ascii = "....webm")))
        assertEquals(emptySet<String>(), signatureTypes(header(0x1A, 0x45, 0xDF, 0xA3, ascii = "....matroska")))
        assertEquals(setOf("video/mp4", "audio/mp4"), signatureTypes(video))
        assertEquals(setOf("audio/mp4"), signatureTypes(audio))
        assertEquals(setOf("video/mp4"), signatureTypes(ftyp("M4V ")))
        assertEquals(emptySet<String>(), signatureTypes(ftyp("qt  ")))
        assertEquals(emptySet<String>(), signatureTypes(ftyp("heic")))
        assertEquals(emptySet<String>(), signatureTypes(ftyp("mif1")))
        assertTrue("audio/aac" in signatureTypes(header(0xFF, 0xF1, 0x50, 0x80)))
        assertEquals(setOf("audio/aac"), signatureTypes(header(ascii = "ADIF")))
        assertEquals(setOf("audio/mpeg"), signatureTypes(header(ascii = "ID3")))
        assertEquals(setOf("audio/mpeg"), signatureTypes(header(0xFF, 0xFB, 0x90, 0x64)))
        assertEquals(emptySet<String>(), signatureTypes(header(ascii = "%PDF-1.7")))
        assertEquals(emptySet<String>(), signatureTypes(byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte())))
    }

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
                val bytes = file.readBytes()
                when {
                    medium == CaptureMedium.PHOTO && bytes.contentEquals(photo) -> "image/png"
                    medium == CaptureMedium.AUDIO && bytes.contentEquals(audio) -> "audio/mp4"
                    medium == CaptureMedium.AUDIO && bytes.contentEquals(wav) -> "audio/wav"
                    medium == CaptureMedium.VIDEO && bytes.contentEquals(video) -> "video/mp4"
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
        val filenames = mutableListOf<String>()
        val jobs = mutableListOf<MediaProgress>()
        var fail = false
        var loseReplyAfterCommit = false
        var hideJobs = false
        override fun observeMedia(connection: DeviceConnection) = snapshot
        override suspend fun enqueueMedia(connection: DeviceConnection, draft: MemoryCreate, inputs: List<MediaInput>) {
            sent += draft
            assets += inputs.single().id
            filenames += inputs.single().filename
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
