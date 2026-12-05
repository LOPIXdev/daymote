package dev.lopix.daymote.mobile

import android.content.ClipData
import android.content.ClipboardManager
import android.os.PersistableBundle
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import java.util.UUID
import dev.lopix.daymote.nativecapture.QueuedCapture

private val daymoteColors = lightColorScheme(
    primary = Color(0xFF354C3C), onPrimary = Color.White,
    secondaryContainer = Color(0xFFE5ECDA), onSecondaryContainer = Color(0xFF354C3C),
    background = Color(0xFFF7F7F0), onBackground = Color(0xFF242E26),
    surface = Color(0xFFFFFFFC), onSurface = Color(0xFF242E26),
    surfaceVariant = Color(0xFFE5ECDA), onSurfaceVariant = Color(0xFF586458),
    outline = Color(0xFF737E70), outlineVariant = Color(0xFFD7DBCE), error = Color(0xFF8A3326),
)

private enum class Page(val title: String) { CAPTURE("Capture"), TODAY("Today"), CONNECTION("Connection") }
private enum class CaptureMode(val title: String, val medium: CaptureMedium? = null) {
    TEXT("Text"), DICTATION("Dictation"), PHOTO("Photo", CaptureMedium.PHOTO), VIDEO("Video", CaptureMedium.VIDEO),
    AUDIO("Audio", CaptureMedium.AUDIO),
}

@Composable
internal fun DaymoteApp(
    workspace: MobileWorkspace,
    startSpeech: (useSystem: Boolean) -> Unit,
    finishSpeech: () -> Unit,
    cancelSpeech: () -> Unit,
    speechLanguage: SpeechLanguage,
    chooseSpeechLanguage: (SpeechLanguage) -> Unit,
    protectConnection: (Boolean) -> Unit,
    startMedia: (CaptureMedium, Boolean) -> Unit,
) {
    var page by rememberSaveable { mutableStateOf(Page.CAPTURE) }
    var selected by remember(workspace.connectionVersion, workspace.day) { mutableStateOf<UUID?>(null) }
    val focus = LocalFocusManager.current
    val clipboard = LocalContext.current.getSystemService(ClipboardManager::class.java)
    val copy: (String) -> Unit = { text ->
        val clip = ClipData.newPlainText("Daymote entry", text)
        clip.description.extras = PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
        clipboard?.setPrimaryClip(clip)
    }
    val open: (Page) -> Unit = {
        if (it != page) {
            selected = null
            cancelSpeech()
            workspace.media?.interrupt()
            focus.clearFocus()
            page = it
        } else if (it == Page.TODAY) {
            selected = null
            workspace.cancelEdit()
            workspace.selectToday()
        }
    }
    BackHandler(page != Page.CAPTURE || workspace.voice != null) {
        when {
            workspace.voice != null -> cancelSpeech()
            page == Page.TODAY && selected != null -> {
                selected = null
                workspace.cancelEdit()
            }
            else -> open(Page.CAPTURE)
        }
    }
    LaunchedEffect(workspace.journalProblem) {
        if (workspace.journalProblem == JournalProblem.AUTH) selected = null
    }
    LaunchedEffect(workspace.media?.snapshot?.lastSynced?.id) {
        if (workspace.media?.snapshot?.lastSynced != null) workspace.refreshJournalIfVisible()
    }
    val activePage = page
    DisposableEffect(activePage) {
        if (activePage == Page.TODAY) workspace.openJournal()
        if (activePage == Page.CONNECTION) protectConnection(true)
        onDispose {
            if (activePage == Page.TODAY) workspace.closeJournal()
            if (activePage == Page.CONNECTION) protectConnection(false)
        }
    }

    MaterialTheme(colorScheme = daymoteColors) {
        Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
                Column(Modifier.widthIn(max = 720.dp).fillMaxSize().safeDrawingPadding().imePadding()) {
                    Text("Daymote", modifier = Modifier.padding(horizontal = 20.dp, vertical = 10.dp),
                        style = MaterialTheme.typography.headlineMedium, fontFamily = FontFamily.Serif)
                    ShellTabs(Page.entries.map { it.title }, page.ordinal) { open(Page.entries[it]) }
                    when (page) {
                        Page.CAPTURE -> CapturePane(workspace, onConnect = { open(Page.CONNECTION) }, startSpeech = {
                            focus.clearFocus()
                            startSpeech(it)
                        }, finishSpeech, cancelSpeech, speechLanguage, chooseSpeechLanguage, copy, startMedia)
                        Page.TODAY -> TodayPane(workspace, selected, { selected = it }, { open(Page.CONNECTION) }, copy)
                        Page.CONNECTION -> ConnectionPane(workspace)
                    }
                }
            }
        }
    }
}

@Composable
private fun ShellTabs(labels: List<String>, current: Int, select: (Int) -> Unit) {
    TabRow(selectedTabIndex = current, containerColor = MaterialTheme.colorScheme.background) {
        labels.forEachIndexed { index, label ->
            Tab(selected = index == current, onClick = { select(index) }, text = { Text(label) })
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CapturePane(
    workspace: MobileWorkspace,
    onConnect: () -> Unit,
    startSpeech: (Boolean) -> Unit,
    finishSpeech: () -> Unit,
    cancelSpeech: () -> Unit,
    speechLanguage: SpeechLanguage,
    chooseSpeechLanguage: (SpeechLanguage) -> Unit,
    copy: (String) -> Unit,
    startMedia: (CaptureMedium, Boolean) -> Unit,
) {
    var confirmClear by remember { mutableStateOf(false) }
    var chooseLanguage by remember { mutableStateOf(false) }
    var preferredMode by rememberSaveable { mutableStateOf(CaptureMode.TEXT) }
    val editor = workspace.editor
    val voice = workspace.voice
    val media = workspace.media
    val mediaDraft = media?.draft
    val mode = when {
        voice != null || editor.original != null -> CaptureMode.DICTATION
        editor.text.isNotEmpty() -> CaptureMode.TEXT
        mediaDraft != null -> CaptureMode.entries.first { it.medium == mediaDraft.medium }
        else -> preferredMode
    }
    val locked = workspace.draftLocked
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)) {
        SectionTitle("Capture a thought")
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            CaptureMode.entries.forEach { input ->
                FilterChip(
                    selected = mode == input,
                    onClick = { preferredMode = input },
                    label = { Text(input.title) },
                    modifier = Modifier.heightIn(min = 48.dp),
                    enabled = !workspace.busy && !locked && voice == null && (mediaDraft == null || mode == input) &&
                        (editor.text.isEmpty() && editor.original == null || mode == input),
                )
            }
        }
        val medium = mode.medium
        if (medium != null && media != null) {
            MediaCapturePanel(media, medium, startMedia) { preferredMode = mode }
        } else EntryPanel {
            if (locked) {
                StatusText("This draft belongs to another connection. Restore that connection to continue.", error = true)
                TextButton(onClick = { confirmClear = true }, enabled = !workspace.busy) { Text("Clear draft") }
            } else if (voice != null) {
                StatusText(voice.phase.label)
                if (voice.engine == SpeechEngine.SYSTEM) Text("System speech may use the network.")
                voice.partial?.let { Text(it, style = MaterialTheme.typography.bodyLarge) }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = finishSpeech, enabled = voice.phase == VoicePhase.LISTENING) { Text("Finish") }
                    TextButton(onClick = cancelSpeech) { Text("Cancel speech") }
                }
            } else {
                editor.original?.let { EntryText("Original transcript", it) }
                val invalid = editor.text.isNotEmpty() && !validText(editor.text)
                if (mode == CaptureMode.TEXT || editor.original != null) {
                    OutlinedTextField(
                        value = editor.text, onValueChange = workspace::changeText,
                        modifier = Modifier.fillMaxWidth(), minLines = 3, maxLines = 8,
                        enabled = !workspace.busy,
                        label = { Text(if (mode == CaptureMode.TEXT) "Your thought" else "Reviewed text") },
                        isError = invalid,
                        supportingText = if (invalid) ({ Text("Enter 1–10,000 characters with some text.") }) else null,
                    )
                }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (mode == CaptureMode.TEXT || editor.original != null) {
                        Button(onClick = workspace::saveDraft, enabled = !workspace.busy && editor.payload() != null) {
                            Text("Save entry")
                        }
                    }
                    if (mode == CaptureMode.DICTATION && editor.canSpeak) {
                        if (editor.original == null) {
                            Button(onClick = { startSpeech(false) }, enabled = !workspace.busy) { Text("Start dictation") }
                        } else {
                            OutlinedButton(onClick = { startSpeech(false) }, enabled = !workspace.busy) { Text("Continue dictation") }
                        }
                        if (workspace.offerSystemSpeech) {
                            TextButton(onClick = { startSpeech(true) }, enabled = !workspace.busy) { Text("Use system speech") }
                        }
                    }
                    if (editor.text.isNotEmpty() || editor.original != null) {
                        TextButton(onClick = { confirmClear = true }, enabled = !workspace.busy) { Text("Clear draft") }
                    }
                }
                if (mode == CaptureMode.DICTATION) {
                    Box {
                        TextButton(onClick = { chooseLanguage = true }, enabled = !workspace.busy) {
                            Text("Speech language · ${speechLanguage.label}")
                        }
                        DropdownMenu(expanded = chooseLanguage, onDismissRequest = { chooseLanguage = false }) {
                            SpeechLanguage.entries.forEach { language ->
                                DropdownMenuItem(text = { Text(language.label) }, onClick = {
                                    chooseLanguage = false
                                    chooseSpeechLanguage(language)
                                })
                            }
                        }
                    }
                }
                if (editor.text.isNotEmpty() || editor.original != null) StatusText("Draft in this session")
                if (mode == CaptureMode.DICTATION) workspace.voiceError?.let { StatusText(it, error = true) }
            }
            workspace.captureStatus?.let { StatusText(it, error = it.startsWith("Could not")) }
        }
        if (workspace.url == null && !workspace.busy) {
            TextButton(onClick = onConnect) { Text("Set up a connection to sync") }
        }
        workspace.queueStatus?.let { StatusText(it, error = it.startsWith("Could not")) }
        PendingEntries(workspace, copy)
        if (media != null) MediaQueuePanel(media, workspace.zone)
    }
    if (confirmClear) ConfirmAction("Clear this draft?", "The text in the editor will be cleared.", "Clear draft",
        onDismiss = { confirmClear = false }, onConfirm = { confirmClear = false; workspace.clearDraft() })
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PendingEntries(workspace: MobileWorkspace, copy: (String) -> Unit) {
    if (workspace.pending.isEmpty()) return
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionTitle("Pending entries")
        if (workspace.pending.any { !it.terminal }) {
            OutlinedButton(onClick = workspace::retryPending, enabled = !workspace.busy) { Text("Retry sync") }
        }
        workspace.pending.forEach { pending ->
            PendingEntryPanel(workspace, pending, copy)
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun PendingEntryPanel(workspace: MobileWorkspace, item: QueuedCapture, copy: (String) -> Unit) {
    val version = workspace.connectionVersion
    var discard by remember(item.payload.id, version) { mutableStateOf(false) }
    EntryPanel {
        StatusText(if (item.error == null) "Pending" else "Needs attention", item.error != null)
        Text(displayTime(item.payload.capturedAt, workspace.zone), style = MaterialTheme.typography.labelMedium)
        Text(item.payload.displayText)
        item.error?.let { Text(it) }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TextButton(onClick = { copy(item.payload.displayText) }) { Text("Copy pending text") }
            if (item.payload.displayText != item.payload.original) {
                TextButton(onClick = { copy(item.payload.original) }) { Text("Copy original") }
            }
            TextButton(onClick = { discard = true }, enabled = !workspace.busy) { Text("Discard pending copy") }
        }
    }
    if (discard) {
        ConfirmAction("Discard this pending copy?", "An entry already received by Daymote stays in the journal.", "Discard copy",
            onDismiss = { discard = false }, onConfirm = { discard = false; workspace.discardPending(item.payload.id, version) })
    }
}

@Composable
private fun ConnectionPane(workspace: MobileWorkspace) {
    var address by remember(workspace.url) { mutableStateOf(workspace.url.orEmpty()) }
    var token by remember { mutableStateOf("") }
    var confirmForget by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)) {
        SectionTitle("Connection")
        EntryPanel {
            Text("Use the API URL and phone device token issued by your Daymote administrator.")
            Text("Pending entries stay with their Daymote workspace and API URL.")
            OutlinedTextField(address, { address = it }, Modifier.fillMaxWidth(), enabled = !workspace.busy,
                label = { Text("API URL") }, placeholder = { Text("https://example.com/api/v1") }, singleLine = true,
                // Routes are case-sensitive: keyboard autocorrection must not rewrite /api/v1 (as the Wear field already prevents).
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false))
            OutlinedTextField(token, { token = it }, Modifier.fillMaxWidth(), enabled = !workspace.busy,
                label = { Text("Device token") }, singleLine = true,
                visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
            Button(onClick = { workspace.saveConnection(address, token) { token = "" } },
                enabled = !workspace.busy && address.isNotBlank() && token.isNotBlank()) { Text("Save connection") }
            workspace.settingsStatus?.let { StatusText(it) }
            if (workspace.url != null) {
                TextButton(onClick = { confirmForget = true }, enabled = !workspace.busy) { Text("Forget connection") }
            }
        }
    }
    if (confirmForget) ConfirmAction("Forget this connection?", "The saved URL and device token will be removed.", "Forget connection",
        onDismiss = { confirmForget = false }, onConfirm = { confirmForget = false; workspace.forgetConnection() })
}

@Composable
internal fun EntryPanel(content: @Composable ColumnScope.() -> Unit) {
    OutlinedCard(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.outlinedCardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp), content = content)
    }
}

@Composable
internal fun SectionTitle(title: String) {
    Text(title, style = MaterialTheme.typography.headlineSmall, fontFamily = FontFamily.Serif)
}

@Composable
internal fun EntryText(label: String, content: String) {
    Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    Text(content, style = MaterialTheme.typography.bodyLarge)
}

@Composable
internal fun StatusText(message: String, error: Boolean = false) {
    Text(message, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        color = if (error) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
internal fun ConfirmAction(title: String, message: String, action: String, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    AlertDialog(onDismissRequest = onDismiss, title = { Text(title) }, text = { Text(message) },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
        confirmButton = { TextButton(onClick = onConfirm) { Text(action) } })
}
