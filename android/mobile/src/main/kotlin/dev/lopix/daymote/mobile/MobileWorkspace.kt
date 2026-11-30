package dev.lopix.daymote.mobile

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dev.lopix.daymote.core.CaptureApi
import dev.lopix.daymote.core.CaptureApiException
import dev.lopix.daymote.core.CaptureDraft
import dev.lopix.daymote.core.CaptureRecord
import dev.lopix.daymote.nativecapture.ConnectionStore
import dev.lopix.daymote.nativecapture.DeviceConnection
import dev.lopix.daymote.nativecapture.Outbox
import dev.lopix.daymote.nativecapture.QueueFailure
import dev.lopix.daymote.nativecapture.QueuedCapture
import java.io.EOFException
import java.io.IOException
import java.io.InterruptedIOException
import java.net.ProtocolException
import java.net.SocketException
import java.util.UUID
import javax.net.ssl.SSLException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal enum class SpeechEngine { ON_DEVICE, SYSTEM }

internal enum class SpeechLanguage(val label: String, val tag: String?) {
    SYSTEM("System default", null), ENGLISH("English (US)", "en-US"), TURKISH("Turkish", "tr-TR"),
}

internal enum class VoicePhase(val label: String) {
    PERMISSION("Waiting for microphone…"), STARTING("Starting speech…"),
    LISTENING("Listening…"), TRANSCRIBING("Preparing transcript…"),
}

internal data class VoiceAttempt(
    val round: Long,
    val draft: CaptureDraft,
    val engine: SpeechEngine,
    val language: SpeechLanguage,
    val phase: VoicePhase = VoicePhase.PERMISSION,
    val partial: String? = null,
)

internal data class InboxEdit(val id: UUID, val text: String)

internal class MobileWorkspace(
    private val store: ConnectionStore,
    private val outbox: Outbox,
    private val allowDebugHttp: Boolean = BuildConfig.DEBUG,
    private val io: CoroutineDispatcher = Dispatchers.IO,
    private val beginDraft: () -> CaptureDraft = { CaptureDraft.begin() },
) : ViewModel() {
    private var connection: DeviceConnection? = null
    private var queueObserver: Job? = null
    private var inboxRefresh: Job? = null
    private var client: CaptureApi? = null
    private var voiceRound = 0L

    var busy by mutableStateOf(false)
        private set
    var url by mutableStateOf<String?>(null)
        private set
    var settingsStatus by mutableStateOf<String?>(null)
        private set
    var editor by mutableStateOf(CaptureEditor())
        private set
    var voice by mutableStateOf<VoiceAttempt?>(null)
        private set
    var voiceError by mutableStateOf<String?>(null)
        private set
    var offerSystemSpeech by mutableStateOf(false)
        private set
    var pending by mutableStateOf(emptyList<QueuedCapture>())
        private set
    var lastSynced by mutableStateOf<UUID?>(null)
        private set
    var captureStatus by mutableStateOf<String?>(null)
        private set
    var records by mutableStateOf<List<CaptureRecord>?>(null)
        private set
    var inboxError by mutableStateOf<String?>(null)
        private set
    var edit by mutableStateOf<InboxEdit?>(null)
        private set

    init {
        work {
            storeAction("Could not read the saved connection. Enter it again.") {
                withContext(io) { store.load() }?.let(::connect)
            }
        }
    }

    fun changeText(text: String) {
        if (voice != null || busy) return
        val draft = editor.draft ?: if (text.isEmpty()) null else beginDraft()
        editor = editor.copy(draft = draft, text = text)
        captureStatus = null
        voiceError = null
    }

    fun clearDraft() {
        if (voice != null) return
        editor = CaptureEditor()
        voiceError = null
        offerSystemSpeech = false
    }

    fun beginVoice(engine: SpeechEngine, language: SpeechLanguage): VoiceAttempt? {
        if (busy || voice != null || !editor.canSpeak) return null
        if (editor.original == null) editor = CaptureEditor()
        val draft = editor.draft ?: beginDraft()
        return VoiceAttempt(++voiceRound, draft, engine, language).also {
            voice = it
            voiceError = null
            captureStatus = null
            offerSystemSpeech = false
        }
    }

    fun voicePhase(round: Long, phase: VoicePhase) {
        val attempt = voice?.takeIf { it.round == round } ?: return
        voice = attempt.copy(phase = phase)
    }

    fun voicePartial(round: Long, text: String) {
        val attempt = voice?.takeIf { it.round == round } ?: return
        voice = attempt.copy(partial = text)
    }

    fun voiceResult(round: Long, text: String?) {
        val attempt = voice?.takeIf { it.round == round } ?: return
        voice = null
        if (text == null || !validText(text)) {
            voiceError = "No usable transcript. Try again or type your thought."
            offerSystemSpeech = attempt.engine == SpeechEngine.ON_DEVICE
            return
        }
        if (editor.original == null) {
            editor = CaptureEditor(attempt.draft, text, text)
        } else {
            val previous = editor.text
            val needsSpace = previous.isNotEmpty() && !previous.last().isWhitespace() && !text.first().isWhitespace()
            val separator = if (needsSpace) " " else ""
            editor = editor.copy(text = previous + separator + text)
        }
    }

    fun voiceFailed(round: Long, message: String, canTrySystem: Boolean = false) {
        val attempt = voice?.takeIf { it.round == round } ?: return
        voice = null
        voiceError = message
        offerSystemSpeech = canTrySystem && attempt.engine == SpeechEngine.ON_DEVICE
    }

    fun voiceUnavailable() {
        voiceError = "Speech recognition is unavailable. You can still type your thought."
    }

    fun saveDraft() = work {
        if (voice != null) return@work
        val payload = editor.payload() ?: return@work
        val owner = connection
        if (owner == null) {
            captureStatus = "Set up Connection to save. Your draft is still open."
            return@work
        }
        queueAction("Could not save on this device. Your draft is still open.") {
            outbox.enqueue(owner, payload)
            clearDraft()
            captureStatus = if (lastSynced == payload.id) "Synced" else "Saved on device · Pending"
        }
    }

    fun retryPending() = work {
        val owner = connection ?: return@work
        queueAction("Could not schedule sync. Try again.") {
            outbox.retry(owner)
            if (pending.any { !it.terminal }) captureStatus = "Retry queued."
        }
    }

    fun discardPending(id: UUID) = work {
        val owner = connection ?: return@work
        queueAction("Could not discard the pending copy. Try again.") {
            outbox.discard(owner, listOf(id))
            captureStatus = "Pending copy discarded."
        }
    }

    fun saveConnection(address: String, token: String, onSaved: () -> Unit = {}) = work {
        settingsStatus = null
        val destination = address.trim().removeSuffix("/")
        val connection = try {
            DeviceConnection(destination, token.trim(), allowDebugHttp)
        } catch (error: IllegalArgumentException) {
            settingsStatus = error.message ?: "Check the API URL and device token."
            return@work
        }
        storeAction("Could not save the connection. Try again.") {
            withContext(io) { store.save(connection) }
            connect(connection)
            settingsStatus = "Connection saved."
            onSaved()
        }
    }

    fun forgetConnection() = work {
        storeAction("Could not remove the saved connection. Try again.") {
            withContext(io) { store.forget() }
            connect(null)
            settingsStatus = "Connection removed."
        }
    }

    private fun connect(owner: DeviceConnection?) {
        queueObserver?.cancel()
        connection = owner
        client = owner?.client()
        url = owner?.url
        edit = null
        records = null
        inboxError = null
        captureStatus = null
        pending = emptyList()
        lastSynced = null
        if (owner != null) queueObserver = viewModelScope.launch {
            outbox.observe(owner).catch { captureStatus = "Could not read pending drops." }.collect { snapshot ->
                val newlyBlocked = pending.none { it.failure == QueueFailure.AUTH } &&
                    snapshot.pending.any { it.failure == QueueFailure.AUTH }
                pending = snapshot.pending
                if (newlyBlocked) {
                    cancelInboxRefresh()
                    records = null
                    edit = null
                    inboxError = QueueFailure.AUTH.message
                }
                if (snapshot.lastSynced != null && snapshot.lastSynced != lastSynced && pending.isEmpty()) {
                    captureStatus = "Synced"
                }
                lastSynced = snapshot.lastSynced
            }
        }
    }

    fun refreshInbox() {
        if (busy || client == null) return
        // Enter the busy/finally block before exposing a cancellable job to the UI.
        inboxRefresh = viewModelScope.launch(start = CoroutineStart.UNDISPATCHED) {
            busy = true
            try {
                runInboxRequest { api ->
                    records = try {
                        withContext(io) { api.list() }
                    } catch (error: IOException) {
                        if (!error.isInterruptedInboxRead()) throw error
                        delay(300L)
                        withContext(io) { api.list() }
                    }
                }
            } finally {
                busy = false
            }
        }
    }

    fun cancelInboxRefresh() {
        inboxRefresh?.cancel()
        inboxRefresh = null
    }

    fun startEdit(record: CaptureRecord) {
        if (edit?.id != record.id) edit = InboxEdit(record.id, record.text)
        inboxError = null
    }

    fun changeEdit(text: String) {
        edit = edit?.copy(text = text)
    }

    fun cancelEdit() {
        edit = null
        inboxError = null
    }

    fun saveEdit(record: CaptureRecord) = inboxRequest { api ->
        val text = edit?.takeIf { it.id == record.id }?.text?.takeIf(::validText) ?: return@inboxRequest
        val updated = withContext(io) { api.edit(record.id, text) }
        if (updated.copy(text = record.text) != record || updated.text != text) {
            throw ProtocolException("Unexpected edit response.")
        }
        records = records?.map { if (it.id == record.id) updated else it }
        edit = null
    }

    fun deleteRecord(record: CaptureRecord, onDeleted: () -> Unit) = inboxRequest { api ->
        withContext(io) { api.delete(record.id) }
        records = records?.filterNot { it.id == record.id }
        if (edit?.id == record.id) edit = null
        onDeleted()
    }

    fun clearInboxError() { inboxError = null }

    private fun inboxRequest(action: suspend (CaptureApi) -> Unit) = work {
        runInboxRequest(action)
    }

    private suspend fun runInboxRequest(action: suspend (CaptureApi) -> Unit) {
        val api = client ?: return
        inboxError = null
        try {
            action(api)
        } catch (error: IOException) {
            currentCoroutineContext().ensureActive()
            inboxError = apiMessage(error)
        }
    }

    private fun IOException.isInterruptedInboxRead(): Boolean = when (this) {
        is CaptureApiException, is ProtocolException, is SSLException -> false
        else -> generateSequence<Throwable>(this) { it.cause }.any { cause ->
            cause is SocketException || cause is InterruptedIOException || cause is EOFException
        }
    }

    private fun apiMessage(error: IOException): String {
        if (error is CaptureApiException) {
            return when (error.status) {
                401, 403 -> {
                    records = null
                    edit = null
                    "Access denied. Check the device token in Connection."
                }
                404 -> "This drop is no longer in the inbox. Refresh to update the list."
                409 -> if (error.detail == "capture_deleted") "This drop was deleted on the server."
                    else "The server already has a different drop with this ID."
                413, 422 -> "The server rejected this text or capture data."
                else -> "The server could not complete the request. Try again."
            }
        }
        return if (error is ProtocolException) "Could not verify the server response. Try again."
        else "Could not reach the API. Check your connection and try again."
    }

    private suspend fun storeAction(message: String, action: suspend () -> Unit) {
        try {
            action()
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            settingsStatus = message
        }
    }

    private suspend fun queueAction(message: String, action: suspend () -> Unit) {
        try {
            action()
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            captureStatus = message
        }
    }

    private fun work(action: suspend () -> Unit) {
        if (busy) return
        busy = true
        viewModelScope.launch {
            try {
                action()
            } finally {
                busy = false
            }
        }
    }
}
