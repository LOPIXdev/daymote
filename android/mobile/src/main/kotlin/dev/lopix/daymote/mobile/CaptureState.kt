package dev.lopix.daymote.mobile

import dev.lopix.daymote.core.CaptureDraft
import dev.lopix.daymote.core.CaptureMethod
import dev.lopix.daymote.core.CaptureSource
import dev.lopix.daymote.core.MemoryCreate
import dev.lopix.daymote.core.MemoryRecord
import dev.lopix.daymote.core.MediaKind
import dev.lopix.daymote.nativecapture.MediaProgress
import dev.lopix.daymote.nativecapture.MediaState
import dev.lopix.daymote.nativecapture.QueuedCapture
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID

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

internal val defaultJournalZone: ZoneId = ZoneId.of("Europe/Istanbul")

private val captureTime = DateTimeFormatter.ofPattern("d MMM yyyy, HH:mm", Locale.ENGLISH)

internal fun displayTime(instant: Instant, zone: ZoneId): String = captureTime.withZone(zone).format(instant)

internal sealed interface TimelineEntry {
    val id: UUID
    val capturedAt: Instant
    val text: String

    data class Saved(val record: MemoryRecord) : TimelineEntry {
        override val id get() = record.id
        override val capturedAt get() = record.capturedAt
        override val text get() = record.displayText
    }

    data class Pending(val queued: QueuedCapture) : TimelineEntry {
        override val id get() = queued.payload.id
        override val capturedAt get() = queued.payload.capturedAt
        override val text get() = queued.payload.displayText
    }

    /** A media job still on this phone. It has no server copy to show until its local acknowledgement. */
    data class PendingMedia(val job: MediaProgress) : TimelineEntry {
        override val id get() = job.id
        override val capturedAt get() = job.capturedAt
        override val text get() = ""
    }
}

internal fun timelineEntries(
    day: LocalDate,
    zone: ZoneId,
    records: List<MemoryRecord>,
    pending: List<QueuedCapture>,
    media: List<MediaProgress> = emptyList(),
): List<TimelineEntry> {
    val local = pending.filter { it.payload.capturedAt.atZone(zone).toLocalDate() == day }
    val localMedia = media.filter { it.capturedAt.atZone(zone).toLocalDate() == day }
    val pendingIds = pending.mapTo(mutableSetOf()) { it.payload.id } + media.map { it.id }
    return (records.distinctBy { it.id }.filterNot { it.id in pendingIds }.map(TimelineEntry::Saved) +
        local.map(TimelineEntry::Pending) + localMedia.distinctBy { it.id }.map(TimelineEntry::PendingMedia))
        .sortedWith(compareBy<TimelineEntry> { it.capturedAt }.thenBy { it.id.toString() })
}

/** A short description of a record's attachments, used when it has no display text or note. */
internal fun attachmentSummary(record: MemoryRecord): String? {
    if (record.assets.isEmpty()) return null
    val kinds = record.assets.map { asset ->
        when {
            asset.id == record.originalAudioAssetId -> "Audio recording"
            asset.kind == MediaKind.IMAGE -> "Photo"
            asset.kind == MediaKind.VIDEO -> "Video"
            else -> "Audio"
        }
    }
    return kinds.distinct().joinToString(" · ") + if (kinds.size > 1) " (${kinds.size} attachments)" else ""
}

internal fun mediaStateLabel(state: MediaState): String = when (state) {
    MediaState.PENDING -> "Pending"
    MediaState.UPLOADING -> "Uploading"
    MediaState.UPLOADED -> "Verifying upload"
    MediaState.RETRYABLE -> "Retry available"
    MediaState.BLOCKED -> "Blocked"
    MediaState.AUTH_PAUSED -> "Connection needs attention"
    MediaState.CANCELLED -> "Upload paused"
    MediaState.SYNCED -> "Synced"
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
