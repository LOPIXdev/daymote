package dev.lopix.daymote.mobile

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.lopix.daymote.core.MediaKind
import dev.lopix.daymote.core.MemoryRecord
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID

private val dayLabel = DateTimeFormatter.ofPattern("EEEE, d MMMM yyyy", Locale.ENGLISH)

internal enum class JournalView(val label: String) {
    ORIGINAL("Original Timeline"), REFINED("Refined Journal");

    fun text(record: MemoryRecord): String = if (this == ORIGINAL) record.original else record.displayText
    fun note(record: MemoryRecord): String? = if (this == ORIGINAL) record.originalNote else record.currentNote
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun TodayPane(
    workspace: MobileWorkspace,
    selected: UUID?,
    select: (UUID?) -> Unit,
    onConnect: () -> Unit,
    copy: (String) -> Unit,
) {
    val day = workspace.day
    val zone = workspace.zone
    val records = workspace.records
    val pending = workspace.pending
    val media = workspace.media?.snapshot?.jobs.orEmpty()
    val entries = remember(day, zone, records, pending, media) { timelineEntries(day, zone, records.orEmpty(), pending, media) }
    val record = (entries.firstOrNull { it.id == selected } as? TimelineEntry.Saved)?.record
    if (record != null) {
        EntryDetail(workspace, record, onBack = { workspace.cancelEdit(); select(null) }, copy)
        return
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            DayNavigation(day, workspace.isToday, workspace)
            JournalViews(workspace)
        }
        item { JournalStatus(workspace, onConnect) }
        workspace.queueStatus?.let { status -> item { StatusText(status, error = status.startsWith("Could not")) } }
        workspace.journalNotice?.let { notice -> item { StatusText(notice) } }
        if (records != null && entries.isEmpty() && !workspace.journalLoading && workspace.journalProblem == null) {
            item { Text("No entries for this day.") }
        }
        if (entries.any { it is TimelineEntry.Pending && !it.queued.terminal }) {
            item { OutlinedButton(onClick = workspace::retryPending, enabled = !workspace.busy) { Text("Retry sync") } }
        }
        items(entries, key = { it.id.toString() }) { entry ->
            when (entry) {
                is TimelineEntry.Pending -> PendingEntryPanel(workspace, entry.queued, copy)
                is TimelineEntry.PendingMedia -> EntryPanel {
                    Text("Android · Media · ${displayTime(entry.capturedAt, zone)}",
                        style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text("Saved on this phone · ${mediaStateLabel(entry.job.state)}")
                    StatusText("The server copy appears here after upload. Manage this item from Capture.")
                }
                is TimelineEntry.Saved -> SavedEntryCard(entry.record, zone, workspace.journalView) { select(entry.id) }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun JournalViews(workspace: MobileWorkspace) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        JournalView.entries.forEach { view ->
            FilterChip(selected = workspace.journalView == view, onClick = { workspace.selectJournalView(view) }, label = { Text(view.label) })
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DayNavigation(day: LocalDate, isToday: Boolean, workspace: MobileWorkspace) {
    SectionTitle(if (isToday) "Today" else "Journal day")
    Text(dayLabel.format(day), style = MaterialTheme.typography.titleMedium)
    Text(workspace.zone.id, style = MaterialTheme.typography.labelMedium)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedButton(onClick = { workspace.moveDay(-1) }) { Text("Previous day") }
        OutlinedButton(onClick = { workspace.moveDay(1) }) { Text("Next day") }
        if (!isToday) TextButton(onClick = workspace::selectToday) { Text("Go to today") }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun JournalStatus(workspace: MobileWorkspace, onConnect: () -> Unit) {
    val problem = workspace.journalProblem
    val canConnect = workspace.url == null || problem == JournalProblem.AUTH
    Column {
        if (workspace.journalLoading) StatusText("Loading journal day…")
        if (problem != null) {
            StatusText(problem.message, error = true)
            if (workspace.records != null) StatusText("Showing the last loaded entries for this day.")
            else if (problem != JournalProblem.AUTH && workspace.pending.isNotEmpty()) StatusText("Only pending entries on this phone are available.")
        }
        if (workspace.url == null && !workspace.busy) StatusText("Add a phone connection to load the journal.")
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (canConnect && !workspace.busy) {
                Button(onClick = onConnect) { Text(if (workspace.url == null) "Set up connection" else "Update connection") }
            }
            if (workspace.url != null) {
                TextButton(onClick = workspace::refreshJournal, enabled = !workspace.journalLoading) {
                    Text(if (problem == null) "Refresh day" else "Retry loading")
                }
            }
        }
    }
}

@Composable
private fun SavedEntryCard(record: MemoryRecord, zone: ZoneId, view: JournalView, onClick: () -> Unit) {
    OutlinedCard(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.outlinedCardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            RecordMetadata(record, zone)
            val summary = entrySummary(record, view)
            if (summary.isNotEmpty()) Text(summary, style = MaterialTheme.typography.bodyLarge, maxLines = 4, overflow = TextOverflow.Ellipsis)
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun EntryDetail(workspace: MobileWorkspace, record: MemoryRecord, onBack: () -> Unit, copy: (String) -> Unit) {
    val view = workspace.journalView
    val draft = workspace.edit?.takeIf { it.id == record.id }
    val edit = draft.takeIf { view == JournalView.REFINED }
    val savedText = view.text(record)
    var copied by remember(record.id) { mutableStateOf<String?>(null) }
    var confirmDelete by remember(record.id) { mutableStateOf(false) }
    val canEdit = !workspace.busy && !workspace.journalLoading && workspace.journalProblem == null
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        TextButton(onClick = onBack) { Text("Back to day") }
        SectionTitle("Entry")
        JournalViews(workspace)
        if (edit != null || workspace.journalProblem != null) {
            TextButton(onClick = { workspace.refreshJournal() }, enabled = !workspace.busy && !workspace.journalLoading) {
                Text("Refresh entry")
            }
        }
        workspace.journalProblem?.let {
            StatusText(it.message, error = true)
            StatusText("Showing the last loaded copy.")
        }
        EntryPanel {
            RecordMetadata(record, workspace.zone)
            val revision = record.currentRevision.takeIf { view == JournalView.REFINED }
            if (revision != null) StatusText("${if (revision.kind == "accepted") "Accepted revision" else "Manual revision"} · Version ${revision.resultVersion}")
            if (savedText.isNotEmpty()) EntryText(if (revision == null) "Original" else "Saved text", savedText)
            view.note(record)?.let { EntryText("Note", it) }
            if (edit != null) {
                OutlinedTextField(edit.text, workspace::changeEdit, Modifier.fillMaxWidth(),
                    enabled = !workspace.busy, label = { Text("Revision text") }, minLines = 3, maxLines = 8,
                    isError = !validText(edit.text),
                    supportingText = if (!validText(edit.text)) ({ Text("Enter 1–10,000 characters with some text.") }) else null)
                if (edit.base.version != record.version) {
                    StatusText("A newer version exists. Your unsaved text is still here.", error = true)
                    TextButton(onClick = { workspace.useLatestEditBase(record) }, enabled = canEdit) { Text("Use latest version as base") }
                }
            }
            if (record.assets.isNotEmpty()) RecordAttachments(workspace, record)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (edit == null) {
                    if (view == JournalView.REFINED && savedText.isNotEmpty())
                        OutlinedButton(onClick = { workspace.startEdit(record) }, enabled = canEdit) { Text("Edit revision") }
                    if (savedText.isNotEmpty()) TextButton(onClick = { copy(savedText); copied = "Text copied." }) { Text("Copy") }
                } else {
                    Button(onClick = { workspace.saveEdit(record) }, enabled = canEdit && validText(edit.text)) {
                        Text("Save edit")
                    }
                    TextButton(onClick = workspace::cancelEdit, enabled = !workspace.busy) { Text("Cancel edit") }
                }
            }
            copied?.let { StatusText(it) }
            if (view == JournalView.REFINED) workspace.editError?.let { StatusText(it, error = true) }
            workspace.journalNotice?.let { StatusText(it) }
        }
        if (draft == null) {
            OutlinedButton(onClick = { confirmDelete = true }, enabled = canEdit) { Text("Delete entry") }
        }
        workspace.deleteError?.let { StatusText(it, error = true) }
    }
    if (confirmDelete) ConfirmAction("Delete this entry?",
        "This removes the entry and its photos, audio and video from Daymote on every device. It cannot be undone.",
        "Delete entry", onDismiss = { confirmDelete = false },
        onConfirm = { confirmDelete = false; workspace.deleteRecord(record, onBack) })
}

/** Server copies, read through authorized range requests. Nothing loads or plays until the entry is open. */
@Composable
private fun RecordAttachments(workspace: MobileWorkspace, record: MemoryRecord) {
    SectionTitle("Attachments")
    StatusText("Stored in Daymote. Media is read privately for this connection and not saved on this phone.")
    record.assets.forEach { asset ->
        val key = Triple(workspace.connectionVersion, record.id, asset.id)
        Text("${asset.kind.name.lowercase().replaceFirstChar { it.uppercase() }} · ${asset.mimeType} · " +
            "${(asset.sizeBytes + 1023) / 1024} KiB", style = MaterialTheme.typography.labelMedium)
        when {
            asset.mimeType !in asset.kind.mimeTypes -> StatusText("This attachment type cannot be shown on this phone.")
            asset.kind == MediaKind.IMAGE -> RemoteImage(key, "Photo attachment") { workspace.loadImage(record, asset) }
            else -> MediaPlayback(PlaybackSource.Remote(key) { workspace.mediaReader(record, asset) },
                video = asset.kind == MediaKind.VIDEO,
                noun = if (asset.kind == MediaKind.VIDEO) "video" else if (asset.id == record.originalAudioAssetId) "recording" else "audio")
        }
    }
}

@Composable
private fun RecordMetadata(record: MemoryRecord, zone: ZoneId) {
    Text("${record.source.label()} · ${record.captureMethod.label()} · ${displayTime(record.capturedAt, zone)}",
        style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

private fun entrySummary(record: MemoryRecord, view: JournalView): String {
    val attachments = attachmentSummary(record)
    val text = view.text(record).ifEmpty { view.note(record).orEmpty() }
    return when {
        text.isEmpty() -> attachments.orEmpty()
        attachments == null -> text
        else -> "$attachments\n$text"
    }
}
