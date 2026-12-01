package dev.lopix.daymote.mobile

import dev.lopix.daymote.core.CaptureDraft
import dev.lopix.daymote.core.CaptureMethod
import dev.lopix.daymote.core.CaptureSource
import dev.lopix.daymote.core.MemoryCreate
import dev.lopix.daymote.core.MemoryRecord
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** A phone draft. Dictation keeps every accepted recognition segment separately from the editable display text. */
internal data class CaptureEditor(
    val draft: CaptureDraft? = null,
    val text: String = "",
    val segments: List<String> = emptyList(),
) {
    /** The exact original transcript the server will store, or null for a typed capture. */
    val original: String? get() = segments.takeIf { it.isNotEmpty() }?.joinToString("\n")
    val canSpeak: Boolean get() = segments.size < MAX_SEGMENTS && (segments.isNotEmpty() || text.isEmpty())

    fun payload(): MemoryCreate? {
        if (draft == null || !validText(text) || original?.let(::validText) == false) return null
        return if (segments.isEmpty()) draft.text(CaptureSource.ANDROID, text)
        else draft.dictation(CaptureSource.ANDROID, segments, text)
    }

    private companion object { const val MAX_SEGMENTS = 40 }
}

internal fun validText(text: String): Boolean {
    if (text.codePointCount(0, text.length) > 10_000) return false
    var hasContent = false
    for (point in text.codePoints().toArray()) {
        if (point in 0xD800..0xDFFF) return false
        if (!Character.isWhitespace(point) && !Character.isSpaceChar(point) && point != 0x85) hasContent = true
    }
    return hasContent
}

internal val journalZone: ZoneId = ZoneId.of("Europe/Istanbul")
internal fun journalToday(): LocalDate = LocalDate.now(journalZone)

private val captureTime = DateTimeFormatter.ofPattern("d MMM yyyy, HH:mm", Locale.ENGLISH)
    .withZone(journalZone)

internal fun displayTime(instant: Instant): String = captureTime.format(instant)

internal fun inboxSessions(records: List<MemoryRecord>): List<List<MemoryRecord>> {
    val sorted = records.sortedWith(compareByDescending<MemoryRecord> { it.capturedAt }.thenBy { it.id.toString() })
    val sessions = mutableListOf<MutableList<MemoryRecord>>()
    var previous: Instant? = null
    for (record in sorted) {
        if (previous == null || Duration.between(record.capturedAt, previous) > Duration.ofMinutes(10)) {
            sessions.add(mutableListOf())
        }
        sessions.last().add(record)
        previous = record.capturedAt
    }
    return sessions
}

internal fun CaptureSource.label(): String = when (this) {
    CaptureSource.WEB -> "Web"
    CaptureSource.ANDROID -> "Android"
    CaptureSource.WEAR -> "Wear OS"
    CaptureSource.IOS_SHORTCUT -> "iOS Shortcut"
    CaptureSource.WINDOWS -> "Windows"
}

internal fun CaptureMethod.label(): String = when (this) {
    CaptureMethod.TEXT -> "Text"
    CaptureMethod.DICTATION -> "Dictation"
    CaptureMethod.MEDIA_IMPORT -> "Media import"
    CaptureMethod.AUDIO_RECORDING -> "Audio recording"
}
