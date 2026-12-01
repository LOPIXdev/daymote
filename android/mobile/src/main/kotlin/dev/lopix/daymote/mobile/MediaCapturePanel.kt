package dev.lopix.daymote.mobile

import android.media.MediaPlayer
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.Button
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import dev.lopix.daymote.nativecapture.MediaFailure
import dev.lopix.daymote.nativecapture.MediaProgress
import dev.lopix.daymote.nativecapture.MediaState
import java.io.File
import java.time.ZoneId
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun MediaCapturePanel(
    capture: MediaCapture,
    medium: CaptureMedium,
    start: (CaptureMedium) -> Unit,
    keepMode: () -> Unit,
) {
    EntryPanel {
        val draft = capture.draft
        when {
            capture.locked -> {
                StatusText("Restore the original connection to review this capture.", error = true)
                TextButton(onClick = capture::cancel, enabled = !capture.busy) { Text("Cancel capture") }
            }
            draft == null -> {
                Button(onClick = { start(medium) }, enabled = capture.connected && !capture.busy) {
                    Text(if (medium == CaptureMedium.PHOTO) "Take photo" else "Start recording")
                }
                if (!capture.connected) StatusText("Set up Connection to save captures.")
            }
            capture.busy -> StatusText("Working on this capture…")
            draft.phase == MediaPhase.RECORDING -> {
                RecordingTimer(capture, draft)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = { capture.finishAudio() }) { Text("Stop recording") }
                    TextButton(onClick = capture::cancel) { Text("Cancel recording") }
                }
            }
            draft.phase == MediaPhase.REVIEW -> {
                capture.file?.let { file ->
                    if (draft.medium == CaptureMedium.PHOTO) PhotoPreview(file)
                    else AudioPreview(file)
                }
                val invalid = capture.note.isNotBlank() && !validText(capture.note)
                OutlinedTextField(capture.note, capture::changeNote, Modifier.fillMaxWidth(),
                    label = { Text("Optional note") }, maxLines = 4, enabled = draft.sendNote == null,
                    isError = invalid, supportingText = if (invalid) ({ Text("Use up to 10,000 characters.") }) else null)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = capture::send, enabled = !invalid) {
                        Text(if (draft.sendNote == null) "Send" else "Retry Send")
                    }
                    if (draft.medium == CaptureMedium.PHOTO && draft.sendNote == null) {
                        TextButton(onClick = {
                            capture.cancel()
                            keepMode()
                            start(CaptureMedium.PHOTO)
                        }) { Text("Retake") }
                    }
                    TextButton(onClick = { keepMode(); capture.cancel() }) { Text("Cancel capture") }
                }
            }
            else -> {
                StatusText(if (draft.phase == MediaPhase.CAMERA) "Waiting for the camera result…" else "Waiting for microphone access…")
                TextButton(onClick = capture::cancel) { Text("Cancel capture") }
            }
        }
        capture.status?.let { StatusText(it, error = it.startsWith("Could not")) }
    }
}

@Composable
private fun RecordingTimer(capture: MediaCapture, draft: MediaDraft) {
    var seconds by remember(draft.identity.id) { mutableStateOf(0L) }
    LaunchedEffect(draft.identity.id) {
        while (true) {
            seconds = (capture.recordingMillis() ?: 0L) / 1_000
            delay(250)
        }
    }
    val limit = AndroidOriginalRecorder.MAX_AUDIO_SECONDS
    Text(String.format(Locale.ENGLISH, "Recording · %d:%02d of %d:%02d", seconds / 60, seconds % 60, limit / 60, limit % 60))
}

@Composable
private fun PhotoPreview(file: File) {
    var preview by remember(file) { mutableStateOf<android.graphics.Bitmap?>(null) }
    var failed by remember(file) { mutableStateOf(false) }
    LaunchedEffect(file) {
        preview = withContext(Dispatchers.IO) { previewPhoto(file)?.second }
        failed = preview == null
    }
    preview?.let { Image(it.asImageBitmap(), "Captured photo", Modifier.fillMaxWidth().heightIn(max = 300.dp)) }
    if (failed) StatusText("The photo preview is unavailable.")
}

@Composable
private fun AudioPreview(file: File) {
    var player by remember(file) { mutableStateOf<MediaPlayer?>(null) }
    var failed by remember(file) { mutableStateOf(false) }
    fun stop() {
        player?.release()
        player = null
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(file, lifecycle) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_STOP) stop() }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer); stop() }
    }
    TextButton(onClick = {
        if (player != null) stop()
        else {
            val next = MediaPlayer()
            player = next
            failed = false
            try {
                next.setDataSource(file.absolutePath)
                next.setOnPreparedListener {
                    if (player === next && runCatching { next.start() }.isFailure) {
                        stop()
                        failed = true
                    }
                }
                next.setOnCompletionListener { if (player === next) stop() }
                next.setOnErrorListener { _, _, _ ->
                    if (player === next) { stop(); failed = true }
                    true
                }
                next.prepareAsync()
            } catch (_: Exception) { stop(); failed = true }
        }
    }) { Text(if (player == null) "Play recording" else "Stop playback") }
    if (failed) StatusText("Could not play this recording.", error = true)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun MediaQueuePanel(capture: MediaCapture, zone: ZoneId) {
    val snapshot = capture.snapshot
    if (snapshot.jobs.isEmpty() && snapshot.lastSynced == null) return
    val version = capture.generation
    var discard by remember(version) { mutableStateOf<MediaProgress?>(null) }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionTitle("Media sync")
        snapshot.lastSynced?.let { Text("Synced · ${displayTime(it.capturedAt, zone)}") }
        snapshot.jobs.forEach { job ->
            EntryPanel {
                Text(displayTime(job.capturedAt, zone))
                val label = when (job.state) {
                    MediaState.PENDING -> "Pending"
                    MediaState.UPLOADING -> "Uploading"
                    MediaState.UPLOADED -> "Verifying upload"
                    MediaState.RETRYABLE -> "Retry available"
                    MediaState.BLOCKED -> "Blocked"
                    MediaState.AUTH_PAUSED -> "Connection needs attention"
                    MediaState.CANCELLED -> "Upload paused"
                    MediaState.SYNCED -> "Synced"
                }
                StatusText(label)
                job.failure?.let { failure ->
                    Text(when (failure) {
                        MediaFailure.ACCESS -> "Update the phone token, then retry."
                        MediaFailure.INTERRUPTED, MediaFailure.SERVER -> "Upload was interrupted. The original is kept on this phone."
                        MediaFailure.UNCONFIRMED -> "Daymote could not verify the receipt. The original is kept on this phone."
                        MediaFailure.LOCAL_ORIGINAL -> "The locally saved original could not be read."
                        MediaFailure.REJECTED -> "Daymote rejected the upload."
                    })
                }
                job.assets.firstOrNull { it.state == MediaState.UPLOADING }?.let { asset ->
                    val sent = asset.sentBytes
                    if (sent == null) LinearProgressIndicator(Modifier.fillMaxWidth())
                    else LinearProgressIndicator(progress = { (sent.toFloat() / asset.totalBytes).coerceIn(0f, 1f) },
                        modifier = Modifier.fillMaxWidth())
                }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (job.state in setOf(MediaState.RETRYABLE, MediaState.AUTH_PAUSED, MediaState.CANCELLED)) {
                        TextButton(onClick = { capture.retry(job.id) }, enabled = capture.canChangeQueue) { Text("Retry upload") }
                    }
                    if (job.state in setOf(MediaState.PENDING, MediaState.UPLOADING)) {
                        TextButton(onClick = { capture.pause(job.id) }, enabled = capture.canChangeQueue) { Text("Pause upload") }
                    }
                    TextButton(onClick = { discard = job }, enabled = capture.canChangeQueue) { Text("Discard saved media") }
                }
            }
        }
    }
    discard?.let { job ->
        ConfirmAction("Discard saved media?", "This removes the original from this phone. Media already received by Daymote stays on the server.",
            "Discard media", onDismiss = { discard = null },
            onConfirm = { discard = null; capture.discard(job.id, version) })
    }
}
