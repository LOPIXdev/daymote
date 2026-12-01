@file:UseSerializers(UuidSerializer::class, InstantSerializer::class)

package dev.lopix.daymote.core

import java.time.Clock
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.UUID
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.UseSerializers
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder

@Serializable
enum class CaptureSource {
    @SerialName("web") WEB,
    @SerialName("android") ANDROID,
    @SerialName("wear") WEAR,
    @SerialName("ios_shortcut") IOS_SHORTCUT,
    @SerialName("windows") WINDOWS,
}

@Serializable
enum class CaptureMethod {
    @SerialName("text") TEXT,
    @SerialName("dictation") DICTATION,
    @SerialName("media_import") MEDIA_IMPORT,
    @SerialName("audio_recording") AUDIO_RECORDING,
}

/** Immutable client identity of one capture. Retries always reuse the same UUID and capture instant. */
data class CaptureDraft(val id: UUID, val capturedAt: Instant) {
    fun text(source: CaptureSource, original: String, review: String? = null) = MemoryCreate(
        id, CaptureMethod.TEXT, source, capturedAt, originalText = original,
        initialReview = InitialReview.changed(original, review),
    )

    /** Every accepted recognition segment, in accepted order. The server joins them with one newline. */
    fun dictation(source: CaptureSource, segments: List<String>, review: String? = null): MemoryCreate {
        require(segments.isNotEmpty()) { "Dictation requires at least one accepted segment." }
        return MemoryCreate(
            id, CaptureMethod.DICTATION, source, capturedAt, transcriptSegments = segments.toList(),
            initialReview = InitialReview.changed(segments.joinToString("\n"), review),
        )
    }

    companion object {
        fun begin(clock: Clock = Clock.systemUTC()) =
            CaptureDraft(UUID.randomUUID(), clock.instant().truncatedTo(ChronoUnit.MICROS))
    }
}

@Serializable
data class InitialReview(val text: String? = null, val note: String? = null) {
    internal companion object {
        fun changed(original: String, review: String?) = review?.takeIf { it != original }?.let { InitialReview(text = it) }
    }
}

/** Canonical `POST /api/v1/memories` body. Attachments carry manifest metadata only. */
@Serializable
data class MemoryCreate(
    val id: UUID,
    @SerialName("capture_method") val captureMethod: CaptureMethod,
    val source: CaptureSource,
    @SerialName("captured_at") val capturedAt: Instant,
    @SerialName("original_text") val originalText: String? = null,
    @SerialName("original_transcript") val originalTranscript: String? = null,
    @SerialName("transcript_segments") val transcriptSegments: List<String> = emptyList(),
    @SerialName("original_note") val originalNote: String? = null,
    @SerialName("initial_review") val initialReview: InitialReview? = null,
    @SerialName("original_audio_asset_id") val originalAudioAssetId: UUID? = null,
    val assets: List<MediaAsset> = emptyList(),
) {
    val transcript: String?
        get() = if (transcriptSegments.isNotEmpty()) transcriptSegments.joinToString("\n") else originalTranscript
    val original: String get() = originalText ?: transcript.orEmpty()
    val displayText: String get() = initialReview?.text ?: original
}

/** The minimal create acknowledgement. Capture-only devices receive only this. */
@Serializable
data class CaptureReceipt(
    val id: UUID,
    @SerialName("captured_at") val capturedAt: Instant,
    @SerialName("received_at") val receivedAt: Instant,
)

@Serializable
data class RevisionRecord(
    val id: UUID,
    val kind: String,
    val provenance: String,
    @SerialName("input_version") val inputVersion: Long,
    @SerialName("source_revision_id") val sourceRevisionId: UUID? = null,
    @SerialName("result_version") val resultVersion: Long,
    @SerialName("created_at") val createdAt: Instant,
    val text: String? = null,
    val note: String? = null,
)

/** The owner and phone representation of a ready memory. Originals stay separate from the current revision. */
@Serializable
data class MemoryRecord(
    val id: UUID,
    @SerialName("captured_at") val capturedAt: Instant,
    @SerialName("received_at") val receivedAt: Instant,
    @SerialName("capture_method") val captureMethod: CaptureMethod,
    val source: CaptureSource,
    @SerialName("capture_offset_minutes") val captureOffsetMinutes: Int? = null,
    @SerialName("capture_zone") val captureZone: String? = null,
    @SerialName("original_text") val originalText: String? = null,
    @SerialName("original_transcript") val originalTranscript: String? = null,
    @SerialName("transcript_segments") val transcriptSegments: List<String> = emptyList(),
    @SerialName("original_note") val originalNote: String? = null,
    val state: String,
    val version: Long,
    @SerialName("current_revision") val currentRevision: RevisionRecord? = null,
    @SerialName("original_audio_asset_id") val originalAudioAssetId: UUID? = null,
    val assets: List<ReaderMediaAsset> = emptyList(),
) {
    val original: String get() = originalText ?: originalTranscript.orEmpty()
    val displayText: String get() = currentRevision?.text ?: original
    val currentNote: String? get() = if (currentRevision != null) currentRevision.note else originalNote

    /** True when this record is the server copy of exactly this create payload. */
    fun acknowledges(memory: MemoryCreate): Boolean =
        id == memory.id && capturedAt == memory.capturedAt && captureMethod == memory.captureMethod &&
            source == memory.source && originalText == memory.originalText && originalTranscript == memory.transcript &&
            transcriptSegments == memory.transcriptSegments && originalNote == memory.originalNote &&
            state == "ready" && version >= (if (memory.initialReview != null) 1 else 0)
}

@Serializable
data class MemoryPage(
    @SerialName("journal_zone") val journalZone: String,
    @SerialName("from_day") val fromDay: String,
    @SerialName("to_day") val toDay: String,
    val items: List<MemoryRecord>,
    @SerialName("next_cursor") val nextCursor: String? = null,
)

internal object UuidSerializer : KSerializer<UUID> {
    override val descriptor = PrimitiveSerialDescriptor("UUID", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: UUID) = encoder.encodeString(value.toString())
    override fun deserialize(decoder: Decoder): UUID = UUID.fromString(decoder.decodeString())
}

internal object InstantSerializer : KSerializer<Instant> {
    override val descriptor = PrimitiveSerialDescriptor("Instant", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: Instant) {
        require(value.nano % 1000 == 0) { "Capture timestamps use microsecond precision." }
        encoder.encodeString(value.toString())
    }

    override fun deserialize(decoder: Decoder): Instant = Instant.parse(decoder.decodeString())
}
