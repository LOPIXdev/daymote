package dev.lopix.daymote.mobile

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.lopix.daymote.core.CaptureDraft
import dev.lopix.daymote.core.CaptureMethod
import dev.lopix.daymote.core.CaptureSource
import dev.lopix.daymote.core.MediaKind
import dev.lopix.daymote.core.MemoryCreate
import dev.lopix.daymote.nativecapture.DeviceConnection
import dev.lopix.daymote.nativecapture.MediaInput
import dev.lopix.daymote.nativecapture.MediaOutbox
import dev.lopix.daymote.nativecapture.MediaSnapshot
import dev.lopix.daymote.nativecapture.MediaState
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal enum class CaptureMedium(val label: String, val kind: MediaKind) {
    PHOTO("Photo", MediaKind.IMAGE), AUDIO("Audio", MediaKind.AUDIO),
}

internal enum class MediaPhase { CAMERA, MICROPHONE, RECORDING, REVIEW }

internal data class MediaDraft(
    val identity: CaptureDraft,
    val asset: UUID,
    val scope: String,
    val medium: CaptureMedium,
    val phase: MediaPhase,
    val mime: String = "",
    val sendNote: String? = null,
) {
    fun payload() = MemoryCreate(
        identity.id,
        if (medium == CaptureMedium.PHOTO) CaptureMethod.MEDIA_IMPORT else CaptureMethod.AUDIO_RECORDING,
        CaptureSource.ANDROID, identity.capturedAt, originalNote = sendNote?.takeUnless(String::isBlank),
        originalAudioAssetId = asset.takeIf { medium == CaptureMedium.AUDIO },
    )
}

/** Reads at most [size] leading bytes. `InputStream.readNBytes` needs API 33, above the phone's minSdk 31. */
internal fun readPrefix(file: File, size: Int): ByteArray = file.inputStream().use { input ->
    val prefix = ByteArray(size)
    var read = 0
    while (read < size) {
        val count = input.read(prefix, read, size - read)
        if (count < 0) break
        read += count
    }
    prefix.copyOf(read)
}

/** ISO base media files (MP4/M4A) start with a size word followed by the `ftyp` box type. */
internal fun hasIsoFileType(file: File): Boolean {
    val header = readPrefix(file, 12)
    return header.size == 12 && header.copyOfRange(4, 8).decodeToString() == "ftyp"
}

/** One private review slot. Camera callbacks and accepted jobs have independent lifetimes. */
internal class MediaDraftStore(
    private val root: File,
    private val freeSpace: (File) -> Long = File::getUsableSpace,
) {
    private val metadata = File(root, "draft")
    private val temporary = File(root, "draft.tmp")
    private val photos = File(root, "photos")
    private val audio = File(root, "audio")

    fun source(draft: MediaDraft) = File(if (draft.medium == CaptureMedium.PHOTO) photos else audio, draft.asset.toString())

    fun restore(): MediaDraft? {
        val draft = if (metadata.isFile) DataInputStream(metadata.inputStream()).use {
            MediaDraft(
                CaptureDraft(UUID.fromString(it.readUTF()), Instant.parse(it.readUTF())),
                UUID.fromString(it.readUTF()), it.readUTF(), CaptureMedium.valueOf(it.readUTF()),
                MediaPhase.valueOf(it.readUTF()), it.readUTF(), if (it.readBoolean()) it.readUTF() else null,
            )
        } else null
        temporary.delete()
        for (directory in listOf(photos, audio)) {
            directory.listFiles().orEmpty().filter { it != draft?.let(::source) }.forEach { it.delete() }
        }
        if (draft?.phase == MediaPhase.MICROPHONE) {
            clear(requireNotNull(draft))
            return null
        }
        return draft
    }

    fun create(draft: MediaDraft) {
        val file = source(draft)
        val directory = requireNotNull(file.parentFile)
        if (!directory.isDirectory && !directory.mkdirs()) throw IOException("Private capture directory unavailable.")
        if (freeSpace(directory) < MIN_FREE_BYTES) throw IOException("Insufficient capture storage.")
        check(file.createNewFile())
        try {
            save(draft)
        } catch (error: Exception) {
            source(draft).delete()
            throw error
        }
    }

    fun save(draft: MediaDraft) {
        FileOutputStream(temporary).use { file ->
            DataOutputStream(file).apply {
                writeUTF(draft.identity.id.toString())
                writeUTF(draft.identity.capturedAt.toString())
                writeUTF(draft.asset.toString())
                writeUTF(draft.scope)
                writeUTF(draft.medium.name)
                writeUTF(draft.phase.name)
                writeUTF(draft.mime)
                writeBoolean(draft.sendNote != null)
                draft.sendNote?.let(::writeUTF)
                flush()
            }
            file.fd.sync()
        }
        Files.move(temporary.toPath(), metadata.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
    }

    fun clear(draft: MediaDraft) {
        Files.deleteIfExists(metadata.toPath())
        source(draft).delete()
    }

    companion object { const val MIN_FREE_BYTES = 32L * 1024 * 1024 }
}

internal interface OriginalRecorder {
    fun start(file: File, limit: () -> Unit, failure: () -> Unit)
    fun stop()
    fun release()
}

internal class MediaCapture(
    private val drafts: MediaDraftStore,
    private val outbox: MediaOutbox,
    private val scope: CoroutineScope,
    private val io: CoroutineDispatcher,
    private val validate: (CaptureMedium, File) -> String?,
    private val revokeCamera: (File) -> Unit,
    private val begin: () -> CaptureDraft = { CaptureDraft.begin() },
    private val elapsed: () -> Long = { System.nanoTime() / 1_000_000 },
) {
    private var connection by mutableStateOf<DeviceConnection?>(null)
    private var observer: Job? = null
    private var recorder: OriginalRecorder? = null
    private var recordingStartedAt by mutableStateOf<Long?>(null)
    private var restored = false
    private var pendingCameraResult: Pair<UUID, Boolean>? = null

    /** Called when a job pauses for authorization while this connection is bound, not for state left by an earlier token. */
    var onAuthorizationPaused: () -> Unit = {}
    var draft by mutableStateOf<MediaDraft?>(null)
        private set
    var note by mutableStateOf("")
        private set
    var busy by mutableStateOf(false)
        private set
    var status by mutableStateOf<String?>(null)
        private set
    var snapshot by mutableStateOf(MediaSnapshot(emptyList()))
        private set
    var generation by mutableStateOf(0L)
        private set

    val locked get() = draft?.scope?.let { it != connection?.scope } == true
    val connected get() = connection != null
    val ownsMicrophone get() = draft?.phase in setOf(MediaPhase.MICROPHONE, MediaPhase.RECORDING)
    val canChangeQueue get() = !busy && !ownsMicrophone && draft?.phase != MediaPhase.CAMERA
    val file get() = draft?.takeUnless { locked }?.let(drafts::source)

    /** Monotonic time since the recorder started, independent of composition or activity recreation. */
    fun recordingMillis(): Long? = recordingStartedAt?.let { (elapsed() - it).coerceAtLeast(0) }

    fun bind(owner: DeviceConnection?) {
        generation++
        if (!restored) {
            restored = true
            captureAction("Could not recover the media draft.") {
                draft = drafts.restore()
                note = draft?.sendNote.orEmpty()
                draft?.takeIf { it.phase == MediaPhase.RECORDING }?.let(::review)
            }
        }
        if (connection != owner && ownsMicrophone) cancel()
        observer?.cancel()
        connection = owner
        snapshot = MediaSnapshot(emptyList())
        pendingCameraResult?.let { (id, accepted) -> cameraResult(id, accepted) }
        pendingCameraResult = null
        if (owner == null) return
        observer = scope.launch {
            var observed = false
            outbox.observeMedia(owner).catch { status = "Could not read saved media." }.collect { value ->
                // A job paused under a replaced token resumes with the new token; only a new pause reflects current access.
                val newlyPaused = observed && snapshot.jobs.none { it.state == MediaState.AUTH_PAUSED } &&
                    value.jobs.any { it.state == MediaState.AUTH_PAUSED }
                observed = true
                snapshot = value
                if (newlyPaused) onAuthorizationPaused()
                val current = draft
                if (!busy && !locked && current?.sendNote != null &&
                    (value.jobs.any { it.id == current.identity.id } || value.lastSynced?.id == current.identity.id)) {
                    accept(current)
                }
            }
        }
    }

    fun prepare(medium: CaptureMedium): MediaDraft? {
        val owner = connection ?: return null
        if (busy || draft != null) return null
        val phase = if (medium == CaptureMedium.PHOTO) MediaPhase.CAMERA else MediaPhase.MICROPHONE
        val current = MediaDraft(begin(), UUID.randomUUID(), owner.scope, medium, phase)
        status = null
        captureAction("Could not create a private capture. Check available storage.") {
            drafts.create(current)
            draft = current
        }
        return draft
    }

    fun cameraResult(id: UUID, accepted: Boolean) {
        if (!restored) {
            pendingCameraResult = id to accepted
            return
        }
        val current = draft?.takeIf { it.identity.id == id && it.phase == MediaPhase.CAMERA && !busy } ?: return
        revokeCamera(drafts.source(current))
        if (!accepted) {
            cancel()
            return
        }
        review(current)
    }

    fun microphoneResult(id: UUID, granted: Boolean, device: OriginalRecorder) {
        val current = draft?.takeIf { it.identity.id == id && it.phase == MediaPhase.MICROPHONE && !locked } ?: return
        if (!granted) {
            cancel()
            status = "Allow microphone access to record audio."
            return
        }
        val recording = current.copy(identity = current.identity.copy(capturedAt = begin().capturedAt), phase = MediaPhase.RECORDING)
        try {
            drafts.save(recording)
        } catch (_: Exception) {
            launchFailed("Could not start audio recording. Check available storage.")
            return
        }
        draft = recording
        recorder = device
        try {
            device.start(drafts.source(recording), { finishAudio(id) }, { audioFailure(id) })
            recordingStartedAt = elapsed()
        } catch (_: Exception) {
            // cancel() releases the recorder and removes the empty private file.
            launchFailed("Could not start audio recording.")
        }
    }

    fun finishAudio(id: UUID? = draft?.identity?.id) {
        val current = draft?.takeIf { it.identity.id == id && it.phase == MediaPhase.RECORDING && !busy } ?: return
        val device = recorder ?: return
        recorder = null
        recordingStartedAt = null
        try {
            device.stop()
        } catch (_: RuntimeException) {
            // A platform limit callback can arrive after the recorder finalized the file.
        } finally {
            device.release()
        }
        review(current)
    }

    private fun audioFailure(id: UUID) {
        if (draft?.identity?.id != id || draft?.phase != MediaPhase.RECORDING || recorder == null) return
        finishAudio(id)
    }

    fun interrupt() {
        if (draft?.phase == MediaPhase.MICROPHONE) cancel()
        if (draft?.phase == MediaPhase.RECORDING) finishAudio()
    }

    fun launchFailed(message: String) {
        cancel()
        status = message
    }

    private fun review(current: MediaDraft) {
        busy = true
        scope.launch {
            try {
                val mime = withContext(io) {
                    val file = drafts.source(current)
                    if (file.length() !in 1..current.medium.kind.maxBytes) null else try {
                        validate(current.medium, file)
                    } catch (_: IOException) {
                        null
                    } catch (_: RuntimeException) {
                        null
                    }
                }
                if (mime !in current.medium.kind.mimeTypes) {
                    clear(current)
                    status = "The capture was empty, too large, or in an unsupported format."
                } else {
                    val ready = current.copy(phase = MediaPhase.REVIEW, mime = requireNotNull(mime))
                    // Keep the completed source available if review metadata cannot be persisted.
                    draft = ready
                    drafts.save(ready)
                }
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                status = "Could not prepare the capture for review."
            } finally {
                busy = false
            }
        }
    }

    fun changeNote(value: String) {
        if (!busy && !locked && draft?.sendNote == null) note = value
    }

    fun send() {
        val current = draft?.takeIf { it.phase == MediaPhase.REVIEW && !locked && !busy } ?: return
        val owner = connection ?: return
        val text = current.sendNote ?: note.takeUnless(String::isBlank).orEmpty()
        if (text.isNotBlank() && !validText(text)) return
        val sending = current.copy(sendNote = text)
        busy = true
        scope.launch {
            try {
                val source = drafts.source(sending)
                withContext(io) { drafts.save(sending) }
                draft = sending
                val extension = when (sending.mime) {
                    "image/jpeg" -> "jpg"
                    "image/png" -> "png"
                    "image/webp" -> "webp"
                    else -> "m4a"
                }
                outbox.enqueueMedia(owner, sending.payload(), listOf(
                    MediaInput(sending.asset, sending.medium.kind, "${sending.medium.label.lowercase()}.$extension", sending.mime, source::inputStream),
                ))
                accept(sending)
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                status = "Could not save media on this phone. Your original is still available. Retry Send."
            } finally {
                busy = false
            }
        }
    }

    private fun accept(current: MediaDraft) {
        status = "Saved on device."
        captureAction("Saved on device. Could not clean up the review copy.") { clear(current) }
    }

    fun cancel() {
        val current = draft?.takeUnless { busy } ?: return
        recorder?.release()
        recorder = null
        recordingStartedAt = null
        if (current.phase == MediaPhase.CAMERA) revokeCamera(drafts.source(current))
        status = null
        captureAction("Could not remove this review copy.") { clear(current) }
    }

    private fun clear(current: MediaDraft) {
        drafts.clear(current)
        draft = null
        note = ""
    }

    fun retry(id: UUID) = queueAction(id, generation, outbox::retryMedia)
    fun pause(id: UUID) = queueAction(id, generation, outbox::cancelMedia)
    fun discard(id: UUID, version: Long) = queueAction(id, version, outbox::discardMedia)

    private fun queueAction(id: UUID, version: Long, action: suspend (DeviceConnection, UUID) -> Unit) {
        val owner = connection ?: return
        if (!canChangeQueue || version != generation || snapshot.jobs.none { it.id == id }) return
        busy = true
        status = null
        scope.launch {
            try {
                action(owner, id)
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                status = "Could not update the saved media. Try again."
            } finally {
                busy = false
            }
        }
    }

    private inline fun captureAction(message: String, action: () -> Unit) {
        try {
            action()
        } catch (_: Exception) {
            status = message
        }
    }
}
