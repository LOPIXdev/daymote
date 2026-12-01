package dev.lopix.daymote.nativecapture

import dev.lopix.daymote.core.CaptureMethod
import dev.lopix.daymote.core.LocalMediaException
import dev.lopix.daymote.core.MediaAsset
import dev.lopix.daymote.core.MediaKind
import dev.lopix.daymote.core.MemoryCreate
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.UUID

/** Opaque directories contain immutable app-private originals. Only the queue can open or release them. */
internal class MediaFiles(private val root: File, private val syncDirectory: (File) -> Unit) {
    fun stage(draft: MemoryCreate, inputs: List<MediaInput>, available: Long, checkActive: () -> Unit): Pair<UUID, MemoryCreate> {
        require(inputs.size in 1..8 && inputs.map(MediaInput::id).distinct().size == inputs.size)
        require(draft.assets.isEmpty() && draft.initialReview == null && draft.capturedAt.nano % 1000 == 0)
        require(draft.captureMethod != CaptureMethod.AUDIO_RECORDING || draft.originalAudioAssetId != null)
        require(draft.originalAudioAssetId == null || inputs.any { it.id == draft.originalAudioAssetId && it.kind == MediaKind.AUDIO })
        for (input in inputs) {
            require(input.mimeType in input.kind.mimeTypes && input.filename.isNotBlank() &&
                input.filename.codePointCount(0, input.filename.length) <= 255 &&
                input.filename !in setOf(".", "..") &&
                input.filename.none { it.isISOControl() || it in "/\\:" })
        }
        val id = UUID.randomUUID()
        val directory = File(root, id.toString())
        if (!root.isDirectory && !root.mkdirs()) throw LocalMediaException("Could not open private media storage.")
        if (!directory.mkdir()) throw LocalMediaException("Could not create private media staging.")
        try {
            var remaining = minOf(available, JOB_BYTES)
            val manifest = inputs.map { input ->
                checkActive()
                val digest = MessageDigest.getInstance("SHA-256")
                val limit = minOf(remaining, input.kind.maxBytes)
                val size = input.open().use { original ->
                    FileOutputStream(file(id, input.id)).use { saved ->
                        val buffer = ByteArray(64 * 1024)
                        var count = 0L
                        while (true) {
                            checkActive()
                            val read = original.read(buffer)
                            if (read == -1) break
                            count += read
                            if (count > limit) throw LocalMediaException("Attachment or local queue size limit exceeded.")
                            saved.write(buffer, 0, read)
                            digest.update(buffer, 0, read)
                        }
                        if (count == 0L) throw LocalMediaException("The attachment is empty.")
                        saved.fd.sync()
                        count
                    }
                }
                remaining -= size
                MediaAsset(input.id, input.kind, input.filename, input.mimeType, size,
                    digest.digest().joinToString("") { "%02x".format(it) })
            }
            syncDirectory(directory)
            syncDirectory(root)
            syncDirectory(requireNotNull(root.parentFile))
            checkActive()
            return id to draft.copy(assets = manifest)
        } catch (error: Exception) {
            release(id)
            throw error
        }
    }

    fun file(directory: UUID, asset: UUID): File = File(File(root, directory.toString()), asset.toString())

    fun release(id: UUID) {
        val directory = File(root, id.toString())
        directory.listFiles()?.forEach { it.delete() }
        directory.delete()
    }

    fun reap(referenced: Set<UUID>) {
        root.listFiles()?.forEach { directory ->
            val id = runCatching { UUID.fromString(directory.name) }.getOrNull()
            if (id != null && id.toString() == directory.name && id !in referenced) release(id)
        }
    }

    fun usedBytes(): Long = root.listFiles().orEmpty().sumOf { directory ->
        directory.listFiles().orEmpty().sumOf(File::length)
    }

    companion object {
        const val JOB_BYTES = 160L * 1024 * 1024
        const val QUEUE_BYTES = 320L * 1024 * 1024
        const val QUEUE_JOBS = 16
    }
}
