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
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal enum class CaptureMedium(val label: String, val kind: MediaKind, val formats: String) {
    PHOTO("Photo", MediaKind.IMAGE, "Use a JPEG, PNG or WebP photo. HEIC photos are not supported."),
    VIDEO("Video", MediaKind.VIDEO, "Use an MP4 or WebM video. QuickTime (MOV) videos are not supported."),
    AUDIO("Audio", MediaKind.AUDIO, "Use AAC, M4A, MP3, Ogg, WAV or WebM audio."),
}

/** CAMERA and PICKER wait for a system activity; IMPORTING copies the selected original into private staging. */
internal enum class MediaPhase { CAMERA, MICROPHONE, RECORDING, PICKER, IMPORTING, REVIEW }

/** A selected original. [declaredSize] comes from the provider and is only a hint; copying enforces actual bytes. */
internal class MediaSource(val declaredSize: Long?, val open: () -> InputStream)

internal class MediaTooLargeException : IOException("The selected original exceeds its size limit.")

internal data class MediaDraft(
    val identity: CaptureDraft,
    val asset: UUID,
    val scope: String,
    val medium: CaptureMedium,
    val phase: MediaPhase,
    val mime: String = "",
    val sendNote: String? = null,
    val imported: Boolean = false,
) {
    private val recording get() = medium == CaptureMedium.AUDIO && !imported

    /** Camera photos and videos and imported files are media imports; only the phone recorder makes an audio recording. */
    fun payload() = MemoryCreate(
        identity.id,
        if (recording) CaptureMethod.AUDIO_RECORDING else CaptureMethod.MEDIA_IMPORT,
        CaptureSource.ANDROID, identity.capturedAt, originalNote = sendNote?.takeUnless(String::isBlank),
        originalAudioAssetId = asset.takeIf { recording },
    )

    /** Generated display name; a provider's filename is never trusted or forwarded. */
    val filename: String get() = (if (imported) "imported-" else "") + medium.label.lowercase() + "." + extension(mime)
}

private fun extension(mime: String) = when (mime) {
    "image/jpeg" -> "jpg"
    "image/png" -> "png"
    "image/webp" -> "webp"
    "video/mp4" -> "mp4"
    "video/webm", "audio/webm" -> "webm"
    "audio/aac" -> "aac"
    "audio/mpeg" -> "mp3"
    "audio/ogg" -> "ogg"
    "audio/wav" -> "wav"
    else -> "m4a"
}

private val ISO_VIDEO_BRANDS = setOf("isom", "iso2", "iso5", "iso6", "mp41", "mp42", "avc1", "M4V ", "dash")
private val ISO_AUDIO_BRANDS = setOf("isom", "iso2", "iso5", "iso6", "mp41", "mp42", "M4A ", "M4B ", "dash")

/**
 * MIME types whose container signature matches [header], mirroring the server's bounded check over the first 64 bytes.
 * MP4 and WebM match both audio and video; the platform validator decides from the tracks.
 */
internal fun signatureTypes(header: ByteArray): Set<String> {
    val head = header.copyOf(minOf(header.size, 64))
    if (head.size < 12) return emptySet()
    fun starts(vararg bytes: Int) = bytes.indices.all { head[it] == bytes[it].toByte() }
    fun ascii(from: Int, to: Int) = String(head, from, to - from, Charsets.ISO_8859_1)
    val b0 = head[0].toInt() and 0xFF
    val b1 = head[1].toInt() and 0xFF
    return buildSet {
        if (starts(0xFF, 0xD8, 0xFF)) add("image/jpeg")
        if (starts(0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)) add("image/png")
        if (ascii(0, 4) == "RIFF" && ascii(8, 12) == "WEBP") add("image/webp")
        if (ascii(0, 4) == "RIFF" && ascii(8, 12) == "WAVE") add("audio/wav")
        if (ascii(0, 4) == "OggS") add("audio/ogg")
        if (starts(0x1A, 0x45, 0xDF, 0xA3) && String(head, Charsets.ISO_8859_1).contains("webm")) {
            add("audio/webm")
            add("video/webm")
        }
        if (ascii(4, 8) == "ftyp") {
            if (ascii(8, 12) in ISO_VIDEO_BRANDS) add("video/mp4")
            if (ascii(8, 12) in ISO_AUDIO_BRANDS) add("audio/mp4")
        }
        if (ascii(0, 4) == "ADIF" || (b0 == 0xFF && b1 and 0xF6 == 0xF0)) add("audio/aac")
        if (ascii(0, 3) == "ID3" || (b0 == 0xFF && b1 and 0xE0 == 0xE0 && b1 and 0x06 != 0)) add("audio/mpeg")
    }
}

/**
 * Streams [open] into [target] without trusting declared sizes: it stops one buffer past [limit] and removes the partial
 * copy on any failure. [checkActive] runs between buffers so a cancelled import stops promptly.
 */
internal fun copyBounded(open: () -> InputStream, target: File, limit: Long, checkActive: () -> Unit): Long {
    try {
        return open().use { input ->
            FileOutputStream(target).use { output ->
                val buffer = ByteArray(64 * 1024)
                var count = 0L
                while (true) {
                    checkActive()
                    val read = input.read(buffer)
                    if (read == -1) break
                    count += read
                    if (count > limit) throw MediaTooLargeException()
                    output.write(buffer, 0, read)
                }
                output.fd.sync()
                count
            }
        }
    } catch (error: Throwable) {
        target.delete()
        throw error
    }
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
    private val videos = File(root, "videos")
    private val audio = File(root, "audio")
    // Imported copies stay outside the FileProvider mapping, which exposes only camera output directories.
    private val imports = File(root, "imports")

    fun source(draft: MediaDraft): File {
        val directory = when {
            draft.imported -> imports
            draft.medium == CaptureMedium.PHOTO -> photos
            draft.medium == CaptureMedium.VIDEO -> videos
            else -> audio
        }
        return File(directory, draft.asset.toString())
    }

    fun availableFor(file: File): Long = freeSpace(requireNotNull(file.parentFile))

    /** The persisted phase without side effects, so recovery can explain a discarded interrupted copy. */
    fun storedPhase(): MediaPhase? = runCatching {
        DataInputStream(metadata.inputStream()).use { input ->
            repeat(5) { input.readUTF() }
            MediaPhase.valueOf(input.readUTF())
        }
    }.getOrNull()

    fun restore(): MediaDraft? {
        val draft = if (metadata.isFile) DataInputStream(metadata.inputStream()).use {
            MediaDraft(
                CaptureDraft(UUID.fromString(it.readUTF()), Instant.parse(it.readUTF())),
                UUID.fromString(it.readUTF()), it.readUTF(), CaptureMedium.valueOf(it.readUTF()),
                MediaPhase.valueOf(it.readUTF()), it.readUTF(), if (it.readBoolean()) it.readUTF() else null,
                // Appended in SP4.3; SP4.2 drafts end before this flag and were never imports.
                imported = it.available() > 0 && it.readBoolean(),
            )
        } else null
        temporary.delete()
        for (directory in listOf(photos, videos, audio, imports)) {
            directory.listFiles().orEmpty().filter { it != draft?.let(::source) }.forEach { it.delete() }
        }
        // Neither a pending permission prompt nor an interrupted copy can resume; a picker or camera result still can.
        if (draft?.phase == MediaPhase.MICROPHONE || draft?.phase == MediaPhase.IMPORTING) {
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
                writeBoolean(draft.imported)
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
    private var pendingImport: Pair<UUID, MediaSource?>? = null
    private var importJob: Job? = null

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
    val canChangeQueue get() = !busy && !ownsMicrophone && draft?.phase !in setOf(MediaPhase.CAMERA, MediaPhase.PICKER)
    val file get() = draft?.takeUnless { locked }?.let(drafts::source)

    /** Monotonic time since the recorder started, independent of composition or activity recreation. */
    fun recordingMillis(): Long? = recordingStartedAt?.let { (elapsed() - it).coerceAtLeast(0) }

    fun bind(owner: DeviceConnection?) {
        generation++
        if (!restored) {
            restored = true
            captureAction("Could not recover the media draft.") {
                val stored = drafts.storedPhase()
                draft = drafts.restore()
                note = draft?.sendNote.orEmpty()
                draft?.takeIf { it.phase == MediaPhase.RECORDING }?.let(::review)
                if (stored == MediaPhase.IMPORTING) status = "The file copy was interrupted. Choose the file again."
            }
        }
        if (connection != owner && ownsMicrophone) cancel()
        observer?.cancel()
        connection = owner
        snapshot = MediaSnapshot(emptyList())
        pendingCameraResult?.let { (id, accepted) -> cameraResult(id, accepted) }
        pendingCameraResult = null
        pendingImport?.let { (id, source) -> importResult(id, source) }
        pendingImport = null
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

    /**
     * Opens the review slot before a system camera, microphone prompt or picker. The capture time is this user action,
     * except for a recording, which takes the recorder start. Imported metadata never replaces it.
     */
    fun prepare(medium: CaptureMedium, import: Boolean = false): MediaDraft? {
        val owner = connection ?: return null
        if (busy || draft != null) return null
        val phase = when {
            import -> MediaPhase.PICKER
            medium == CaptureMedium.AUDIO -> MediaPhase.MICROPHONE
            else -> MediaPhase.CAMERA
        }
        val current = MediaDraft(begin(), UUID.randomUUID(), owner.scope, medium, phase, imported = import)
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

    /**
     * Copies a picked original into private staging while the URI grant is valid. A null [source] is a cancelled picker.
     * The provider's file is only read. Its declared size can reject early, but the copy enforces actual bytes.
     */
    fun importResult(id: UUID, source: MediaSource?) {
        if (!restored) {
            pendingImport = id to source
            return
        }
        val current = draft?.takeIf { it.identity.id == id && it.phase == MediaPhase.PICKER && !busy } ?: return
        if (source == null) {
            cancel()
            return
        }
        val limit = current.medium.kind.maxBytes
        if ((source.declaredSize ?: 0) > limit) {
            reject(current, tooLarge(current.medium))
            return
        }
        val copying = current.copy(phase = MediaPhase.IMPORTING)
        try {
            drafts.save(copying)
        } catch (_: Exception) {
            launchFailed("Could not prepare a private copy. Check available storage.")
            return
        }
        draft = copying
        busy = true
        importJob = scope.launch {
            try {
                val outcome = withContext(io) {
                    val target = drafts.source(copying)
                    val declared = source.declaredSize
                    if (declared != null && drafts.availableFor(target) < declared + MediaDraftStore.MIN_FREE_BYTES) {
                        return@withContext ImportOutcome.STORAGE
                    }
                    try {
                        copyBounded(source.open, target, limit) { ensureActive() }
                        ImportOutcome.COPIED
                    } catch (_: MediaTooLargeException) {
                        ImportOutcome.TOO_LARGE
                    } catch (error: IOException) {
                        if (drafts.availableFor(target) < MediaDraftStore.MIN_FREE_BYTES) ImportOutcome.STORAGE else ImportOutcome.UNREADABLE
                    } catch (_: SecurityException) {
                        ImportOutcome.UNREADABLE
                    }
                }
                if (draft?.identity?.id != id) return@launch
                when (outcome) {
                    ImportOutcome.COPIED -> prepareReview(copying)
                    ImportOutcome.TOO_LARGE -> reject(copying, tooLarge(copying.medium))
                    ImportOutcome.STORAGE -> reject(copying, "Not enough free storage to copy this file. Free up space and choose it again.")
                    ImportOutcome.UNREADABLE -> reject(copying, "Could not read the selected file. Choose it again.")
                }
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                if (draft?.identity?.id == id) reject(copying, "Could not copy the selected file. Choose it again.")
            } finally {
                // cancel() already reset this state when the user stopped the copy.
                if (importJob === coroutineContext[Job]) {
                    importJob = null
                    busy = false
                }
            }
        }
    }

    private enum class ImportOutcome { COPIED, TOO_LARGE, STORAGE, UNREADABLE }

    private fun tooLarge(medium: CaptureMedium) =
        "This ${medium.label.lowercase()} is larger than ${medium.kind.maxBytes / (1024 * 1024)} MiB. Choose a smaller file."

    private fun reject(current: MediaDraft, message: String) {
        captureAction("Could not remove the rejected copy.") { clear(current) }
        status = message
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
                prepareReview(current)
            } finally {
                busy = false
            }
        }
    }

    /** Validates actual bytes and container before review. A camera that ignored size hints is rejected here. */
    private suspend fun prepareReview(current: MediaDraft) {
        try {
            val file = drafts.source(current)
            val (size, mime) = withContext(io) {
                val size = file.length()
                size to (if (size !in 1..current.medium.kind.maxBytes) null else try {
                    validate(current.medium, file)
                } catch (_: IOException) {
                    null
                } catch (_: RuntimeException) {
                    null
                })
            }
            when {
                size == 0L -> reject(current, "The ${current.medium.label.lowercase()} was empty. Try again.")
                size > current.medium.kind.maxBytes -> reject(current, tooLarge(current.medium))
                mime !in current.medium.kind.mimeTypes -> reject(current, "This file is not a supported ${current.medium.label.lowercase()}. ${current.medium.formats}")
                else -> {
                    val ready = current.copy(phase = MediaPhase.REVIEW, mime = requireNotNull(mime))
                    // Keep the completed source available if review metadata cannot be persisted.
                    draft = ready
                    drafts.save(ready)
                }
            }
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            status = "Could not prepare the capture for review."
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
                outbox.enqueueMedia(owner, sending.payload(), listOf(
                    MediaInput(sending.asset, sending.medium.kind, sending.filename, sending.mime, source::inputStream),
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

    /** Cancels a capture before local acceptance. An in-progress import copy stops and its partial copy is removed. */
    fun cancel() {
        val current = draft ?: return
        if (busy) {
            if (current.phase != MediaPhase.IMPORTING) return
            importJob?.cancel()
            importJob = null
            busy = false
        }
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
