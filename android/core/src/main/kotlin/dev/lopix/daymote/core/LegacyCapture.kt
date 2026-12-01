package dev.lopix.daymote.core

import java.time.DateTimeException
import java.time.Instant
import java.util.UUID
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** The pre-SP2.4 queued capture body. Unknown keys fail decoding so unexpected rows are quarantined. */
@Serializable
private data class LegacyCapture(
    val id: String,
    @SerialName("raw_text") val rawText: String,
    @SerialName("captured_at") val capturedAt: String,
    val source: CaptureSource,
    @SerialName("input_type") val inputType: String,
    val text: String? = null,
)

private val canonicalUuid = Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")

/**
 * Converts one queued legacy capture body into the canonical create payload, or returns null when the body is not
 * exactly that shape. The conversion matches `docs/contracts/legacy-queue-conversion.json`.
 */
fun legacyCaptureToMemory(body: String): MemoryCreate? {
    val legacy = try {
        Json.decodeFromString<LegacyCapture>(body)
    } catch (_: IllegalArgumentException) {
        return null
    }
    if (!canonicalUuid.matches(legacy.id)) return null
    val capturedAt = try {
        Instant.parse(legacy.capturedAt).takeIf { it.nano % 1000 == 0 }
    } catch (_: DateTimeException) {
        null
    } ?: return null
    val review = legacy.text?.takeIf { it != legacy.rawText }?.let { InitialReview(text = it) }
    val id = UUID.fromString(legacy.id)
    return when (legacy.inputType) {
        "text" -> MemoryCreate(id, CaptureMethod.TEXT, legacy.source, capturedAt, originalText = legacy.rawText, initialReview = review)
        "voice" -> MemoryCreate(id, CaptureMethod.DICTATION, legacy.source, capturedAt, originalTranscript = legacy.rawText, initialReview = review)
        else -> null
    }
}
