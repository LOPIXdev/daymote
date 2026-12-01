@file:UseSerializers(UuidSerializer::class, InstantSerializer::class)

package dev.lopix.daymote.core

import java.io.IOException
import java.time.Instant
import java.util.UUID
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.UseSerializers
import okhttp3.Call

@Serializable
enum class MediaKind(val maxBytes: Long, val mimeTypes: Set<String>, internal val timeoutSeconds: Long) {
    @SerialName("image") IMAGE(15L * 1024 * 1024, setOf("image/jpeg", "image/png", "image/webp"), 120),
    @SerialName("audio") AUDIO(25L * 1024 * 1024, setOf("audio/aac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/webm"), 240),
    @SerialName("video") VIDEO(80L * 1024 * 1024, setOf("video/mp4", "video/webm"), 600),
}

@Serializable
data class MediaAsset(
    val id: UUID,
    val kind: MediaKind,
    @SerialName("display_filename") val displayFilename: String,
    @SerialName("mime_type") val mimeType: String,
    @SerialName("size_bytes") val sizeBytes: Long,
    val sha256: String,
)

data class MediaDeclaration(val uploaded: Set<UUID>, val readyReaderRecord: Boolean = false)

class LocalMediaException(message: String, cause: Throwable? = null) : IOException(message, cause)

/** Cancels even while an HTTP call is blocked waiting for the socket. */
class MediaCancellation {
    private var cancelled = false
    private var active: Call? = null

    @Synchronized
    fun cancel() {
        cancelled = true
        active?.cancel()
    }

    @Synchronized
    fun check() {
        if (cancelled) throw IOException("Media transfer cancelled.")
    }

    @Synchronized
    internal fun attach(call: Call) {
        check()
        active = call
    }

    @Synchronized
    internal fun detach(call: Call) {
        if (active === call) active = null
    }
}

@Serializable
internal data class MediaReceipt(
    val id: UUID,
    @SerialName("captured_at") val capturedAt: Instant,
    @SerialName("received_at") val receivedAt: Instant,
    val state: String,
    val assets: List<AssetReceipt>,
) {
    fun matches(memory: MemoryCreate, ready: Boolean): Boolean =
        id == memory.id && capturedAt == memory.capturedAt && state in setOf("ready", "pending") &&
            (!ready || state == "ready") && (state == "ready") == assets.all { it.state == "ready" } &&
            assets.size == memory.assets.size && memory.assets.all { asset ->
                assets.singleOrNull { it.id == asset.id }?.let {
                    it.sizeBytes == asset.sizeBytes && it.sha256 == asset.sha256 &&
                        it.state in setOf("pending", "staging", "failed", "ready") &&
                        (it.failure != null) == (it.state == "failed")
                } == true
            }
}

@Serializable
internal data class AssetReceipt(
    val id: UUID,
    val state: String,
    val failure: String?,
    @SerialName("size_bytes") val sizeBytes: Long,
    val sha256: String,
)

@Serializable
internal data class ReaderMediaDeclaration(
    val assets: List<ReaderMediaAsset>,
)

/** Attachment metadata in a reader's memory record. Readers never receive digests; the server verifies originals. */
@Serializable
data class ReaderMediaAsset(
    val id: UUID,
    val kind: MediaKind,
    @SerialName("display_filename") val displayFilename: String,
    @SerialName("mime_type") val mimeType: String,
    @SerialName("size_bytes") val sizeBytes: Long,
    val state: String,
)

@Serializable
internal data class UploadReceipt(
    @SerialName("memory_id") val memoryId: UUID,
    @SerialName("asset_id") val assetId: UUID,
    val state: String,
    @SerialName("size_bytes") val sizeBytes: Long,
    val sha256: String,
    @SerialName("memory_state") val memoryState: String,
)
