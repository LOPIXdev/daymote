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
enum class InputType {
    @SerialName("text") TEXT,
    @SerialName("voice") VOICE,
}

data class CaptureDraft(val id: UUID, val capturedAt: Instant) {
    fun payload(source: CaptureSource, inputType: InputType, rawText: String, text: String? = null) =
        CaptureCreate(id, rawText, capturedAt, source, inputType, text)

    companion object {
        fun begin(clock: Clock = Clock.systemUTC()) =
            CaptureDraft(UUID.randomUUID(), clock.instant().truncatedTo(ChronoUnit.MICROS))
    }
}

@Serializable
data class CaptureCreate(
    val id: UUID,
    @SerialName("raw_text") val rawText: String,
    @SerialName("captured_at") val capturedAt: Instant,
    val source: CaptureSource,
    @SerialName("input_type") val inputType: InputType,
    val text: String? = null,
)

@Serializable
data class CaptureAcknowledgement(
    val id: UUID,
    @SerialName("captured_at") val capturedAt: Instant,
    @SerialName("received_at") val receivedAt: Instant,
)

@Serializable
data class CaptureRecord(
    val id: UUID,
    @SerialName("raw_text") val rawText: String,
    val text: String,
    @SerialName("captured_at") val capturedAt: Instant,
    @SerialName("received_at") val receivedAt: Instant,
    val source: CaptureSource,
    @SerialName("input_type") val inputType: InputType,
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
