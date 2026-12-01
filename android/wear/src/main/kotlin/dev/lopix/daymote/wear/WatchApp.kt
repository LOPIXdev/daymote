package dev.lopix.daymote.wear

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.wear.compose.foundation.lazy.TransformingLazyColumn
import androidx.wear.compose.foundation.lazy.TransformingLazyColumnScope
import androidx.wear.compose.foundation.lazy.rememberTransformingLazyColumnState
import androidx.wear.compose.material3.AppScaffold
import androidx.wear.compose.material3.Button
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.OutlinedButton
import androidx.wear.compose.material3.ScreenScaffold
import androidx.wear.compose.material3.Text
import dev.lopix.daymote.core.CaptureMethod
import dev.lopix.daymote.nativecapture.QueueFailure

@Composable
internal fun WatchApp(workspace: WatchWorkspace, speak: () -> Unit, type: () -> Unit, protectConnection: (Boolean) -> Unit) {
    var configuring by rememberSaveable { mutableStateOf(false) }
    var showingDelivery by rememberSaveable { mutableStateOf(false) }
    val review = workspace.review
    val active = workspace.activeInput
    val closeConnection = {
        configuring = false
        workspace.closeConnection()
    }
    val openConnection = {
        workspace.openConnection()
        configuring = true
    }
    if (configuring) DisposableEffect(Unit) {
        protectConnection(true)
        onDispose { protectConnection(false) }
    }
    val closeDelivery = {
        workspace.confirmDiscard(null)
        showingDelivery = false
    }
    BackHandler(configuring || review != null || active != null || showingDelivery) {
        when {
            configuring -> if (!workspace.busy) closeConnection()
            review != null -> workspace.cancelReview()
            active != null -> workspace.cancelInput()
            showingDelivery -> if (!workspace.busy) closeDelivery()
        }
    }

    MaterialTheme {
        AppScaffold {
            when {
                configuring -> ConnectionScreen(workspace, closeConnection)
                review != null -> ReviewScreen(workspace, review, openConnection)
                workspace.inlineText -> InlineTextScreen(workspace)
                showingDelivery -> DeliveryScreen(workspace, openConnection, closeDelivery)
                else -> CaptureScreen(workspace, speak, type, openConnection) { showingDelivery = true }
            }
        }
    }
}

@Composable
private fun CaptureScreen(
    workspace: WatchWorkspace,
    speak: () -> Unit,
    type: () -> Unit,
    connect: () -> Unit,
    delivery: () -> Unit,
) {
    WatchList {
        item { WatchTitle("Daymote") }
        if (workspace.activeInput == null) {
            item { PrimaryAction("Speak", speak, enabled = !workspace.busy, voice = true) }
            workspace.notice?.let { notice -> item { NoticeText(notice) } }
            if (workspace.textFallback) {
                item { SecondaryAction("Type instead", !workspace.busy, type) }
            }
            if (workspace.url == null) item { CenterText("Set up Connection to send.") }
            val count = workspace.pending.size
            val label = when {
                workspace.authBlocked -> "Delivery · Blocked"
                count > 0 -> "Delivery · $count saved"
                else -> "Delivery"
            }
            if (workspace.url != null) item { SecondaryAction(label, !workspace.busy, delivery) }
            item { SecondaryAction("Connection", !workspace.busy, connect) }
        } else {
            item { NoticeText(WatchNotice("Waiting for input…")) }
            item { SecondaryAction("Cancel", onClick = workspace::cancelInput) }
        }
    }
}

@Composable
private fun DeliveryScreen(workspace: WatchWorkspace, connect: () -> Unit, close: () -> Unit) {
    WatchList {
        item { WatchTitle("Delivery") }
        workspace.deliveryNotice?.let { notice -> item { NoticeText(notice) } }
        if (workspace.lastReceipt != null) item { CenterText("Latest receipt · Synced") }
        if (workspace.authBlocked) {
            item { NoticeText(WatchNotice("Access blocked. Replace the token, then retry.", true)) }
            item { SecondaryAction("Connection", !workspace.busy, connect) }
        }
        if (workspace.pending.any { !it.terminal }) {
            item { SecondaryAction("Retry sync", !workspace.busy, workspace::retryPending) }
        }
        if (workspace.pending.isEmpty() && workspace.deliveryNotice?.error != true) {
            item { CenterText("No pending captures.") }
        }
        workspace.pending.forEach { row ->
            val id = row.payload.id
            item(key = id.toString()) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Transcript(row.payload.displayText, workspace.deliveryLabel(row))
                    if (row.payload.displayText != row.payload.original) {
                        Transcript(row.payload.original, if (row.payload.transcript != null) "Original transcript" else "Original text")
                    }
                    val reason = when (row.failure) {
                        QueueFailure.AUTH -> null
                        QueueFailure.CONFLICT -> "The server already has a different entry with this ID."
                        else -> row.error
                    }
                    reason?.let { NoticeText(WatchNotice(it, true)) }
                }
            }
            if (workspace.discardId == id) {
                item { CenterText("Discard this watch copy?") }
                item { SecondaryAction("Discard copy", !workspace.busy, workspace::discardPending) }
                item { SecondaryAction("Keep copy", !workspace.busy) { workspace.confirmDiscard(null) } }
            } else {
                item { SecondaryAction("Discard…", !workspace.busy) { workspace.confirmDiscard(id) } }
            }
        }
        item { SecondaryAction("Back", !workspace.busy, close) }
    }
}

@Composable
private fun ReviewScreen(workspace: WatchWorkspace, review: WatchReview, connect: () -> Unit) {
    var editing by remember { mutableStateOf(false) }
    val keyboard = LocalSoftwareKeyboardController.current
    BackHandler(editing) {
        keyboard?.hide()
        editing = false
    }
    WatchList {
        item { WatchTitle(if (review.input.type == CaptureMethod.DICTATION) "Review speech" else "Review text") }
        workspace.notice?.takeIf { it.error }?.let { notice -> item { NoticeText(notice) } }
        if (editing) {
            item {
                WatchField("Display text", review.text, workspace::changeReview, multiline = true, openKeyboard = true) {
                    editing = false
                }
            }
            item { PrimaryAction("Done", {
                keyboard?.hide()
                editing = false
            }) }
        } else {
            if (review.text == review.raw) {
                item { Transcript(review.raw) }
            } else {
                item { Transcript(review.text, "Display text") }
            }
            if (!validWatchText(review.text)) item { NoticeText(WatchNotice("Enter 1–10,000 characters.", true)) }
            if (workspace.canSend) {
                item { PrimaryAction("Send", workspace::sendReview, !workspace.busy && validWatchText(review.text)) }
            } else {
                val reason = if (workspace.url == null) "Set up Connection to send." else "Restore this draft’s connection to send."
                item { CenterText(reason) }
                item { PrimaryAction("Connection", connect, !workspace.busy) }
            }
            item { SecondaryAction("Edit text", !workspace.busy) { editing = true } }
            if (review.text != review.raw) {
                item { Transcript(review.raw, if (review.input.type == CaptureMethod.DICTATION) "Original transcript" else "Original text") }
            }
            item { SecondaryAction("Cancel", !workspace.busy, workspace::cancelReview) }
        }
    }
}

@Composable
private fun InlineTextScreen(workspace: WatchWorkspace) {
    val text = workspace.inlineDraft
    val keyboard = LocalSoftwareKeyboardController.current
    WatchList {
        item { WatchTitle("Type a thought") }
        item {
            WatchField("Thought", text, workspace::changeInlineText, multiline = true, openKeyboard = true) {
                workspace.reviewInlineText()
            }
        }
        item { PrimaryAction("Review", {
            keyboard?.hide()
            workspace.reviewInlineText()
        }, validWatchText(text)) }
        item { SecondaryAction("Cancel") {
            keyboard?.hide()
            workspace.cancelInput()
        } }
    }
}

@Composable
private fun ConnectionScreen(workspace: WatchWorkspace, close: () -> Unit) {
    val address = workspace.connectionAddress
    val token = workspace.connectionToken
    var confirmForget by remember { mutableStateOf(false) }
    val keyboard = LocalSoftwareKeyboardController.current

    WatchList {
        item { WatchTitle("Connection") }
        workspace.connectionNotice?.let { notice -> item { NoticeText(notice) } }
        item { WatchField("API URL", address, workspace::changeConnectionAddress, keyboardType = KeyboardType.Uri, enabled = !workspace.busy) }
        item { WatchField("Capture-only device token", token, workspace::changeConnectionToken, keyboardType = KeyboardType.Password, enabled = !workspace.busy) }
        item {
            PrimaryAction("Save connection", {
                keyboard?.hide()
                workspace.saveConnection(address, token, close)
            }, !workspace.busy && address.isNotBlank() && token.isNotBlank())
        }
        if (workspace.url != null) {
            if (confirmForget) {
                item { CenterText("Remove the saved token and URL?") }
                item { SecondaryAction("Remove", !workspace.busy) { workspace.forgetConnection(close) } }
            } else {
                item { SecondaryAction("Forget connection", !workspace.busy) { confirmForget = true } }
            }
        }
        item { SecondaryAction("Back", !workspace.busy, close) }
    }
}

@Composable
private fun WatchList(content: TransformingLazyColumnScope.() -> Unit) {
    val state = rememberTransformingLazyColumnState()
    val configuration = LocalConfiguration.current
    val horizontal = if (configuration.isScreenRound) (configuration.screenWidthDp * 0.14f).dp else 16.dp
    ScreenScaffold(scrollState = state) {
        TransformingLazyColumn(
            state = state,
            modifier = Modifier.fillMaxSize().imePadding(),
            contentPadding = PaddingValues(start = horizontal, end = horizontal, top = 24.dp, bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
            content = content,
        )
    }
}

@Composable
private fun WatchTitle(title: String) {
    Text(title, Modifier.fillMaxWidth(), textAlign = TextAlign.Center, style = MaterialTheme.typography.titleMedium)
}

@Composable
private fun CenterText(text: String) {
    Text(text, Modifier.fillMaxWidth(), textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyMedium)
}

@Composable
private fun NoticeText(notice: WatchNotice) {
    val colors = MaterialTheme.colorScheme
    Text(notice.text, Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite },
        color = if (notice.error) colors.error else colors.onSurfaceVariant,
        textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyMedium)
}

@Composable
private fun Transcript(text: String, label: String? = null) {
    val style = MaterialTheme.typography.bodyLarge
    if (label == null) {
        Text(text, Modifier.fillMaxWidth(), style = style)
    } else {
        Column(Modifier.fillMaxWidth()) {
            Text(label, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelSmall)
            Text(text, style = style)
        }
    }
}

@Composable
private fun PrimaryAction(label: String, onClick: () -> Unit, enabled: Boolean = true, voice: Boolean = false) {
    Button(onClick = onClick, enabled = enabled, modifier = Modifier.fillMaxWidth().heightIn(min = if (voice) 60.dp else 48.dp),
        label = { Text(label, style = if (voice) MaterialTheme.typography.titleMedium else MaterialTheme.typography.labelMedium) })
}

@Composable
private fun SecondaryAction(label: String, enabled: Boolean = true, onClick: () -> Unit) {
    OutlinedButton(onClick = onClick, enabled = enabled, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
        label = { Text(label, style = MaterialTheme.typography.labelMedium) })
}

@Composable
private fun WatchField(
    label: String,
    value: String,
    change: (String) -> Unit,
    keyboardType: KeyboardType = KeyboardType.Text,
    enabled: Boolean = true,
    multiline: Boolean = false,
    openKeyboard: Boolean = false,
    onDone: () -> Unit = {},
) {
    val colors = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(12.dp)
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    BasicTextField(
        value = value,
        onValueChange = change,
        enabled = enabled,
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)
            .background(colors.surfaceContainer, shape).border(1.dp, colors.outline, shape)
            .focusRequester(focus),
        textStyle = MaterialTheme.typography.bodyMedium.copy(color = colors.onSurface),
        singleLine = !multiline,
        maxLines = if (multiline) 4 else 1,
        keyboardOptions = KeyboardOptions(keyboardType = keyboardType, autoCorrectEnabled = multiline, imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = {
            keyboard?.hide()
            onDone()
        }),
        visualTransformation = if (keyboardType == KeyboardType.Password) PasswordVisualTransformation() else VisualTransformation.None,
        cursorBrush = SolidColor(colors.primary),
        decorationBox = { field ->
            Column(Modifier.padding(horizontal = 10.dp, vertical = 5.dp)) {
                Text(label, color = colors.onSurfaceVariant, style = MaterialTheme.typography.labelSmall)
                field()
            }
        },
    )
    LaunchedEffect(openKeyboard) {
        if (openKeyboard) {
            focus.requestFocus()
            keyboard?.show()
        }
    }
}
