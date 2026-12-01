package dev.lopix.daymote.wear

import android.app.Activity
import android.speech.RecognizerIntent
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dev.lopix.daymote.core.CaptureDraft
import dev.lopix.daymote.core.CaptureSource
import dev.lopix.daymote.core.DeviceRole
import dev.lopix.daymote.core.CaptureMethod
import dev.lopix.daymote.nativecapture.ConnectionStore
import dev.lopix.daymote.nativecapture.DeviceConnection
import dev.lopix.daymote.nativecapture.Outbox
import dev.lopix.daymote.nativecapture.QueueFailure
import dev.lopix.daymote.nativecapture.QueuedCapture
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal data class InputAttempt(val draft: CaptureDraft, val type: CaptureMethod, val scope: String?)

/** A reviewed watch capture. A single accepted recognition result is the one transcript segment. */
internal data class WatchReview(val input: InputAttempt, val raw: String, val text: String) {
    fun payload() = if (input.type == CaptureMethod.DICTATION) input.draft.dictation(CaptureSource.WEAR, listOf(raw), text)
    else input.draft.text(CaptureSource.WEAR, raw, text)
}

internal data class WatchNotice(val text: String, val error: Boolean = false)

internal fun validWatchText(text: String): Boolean {
    if (text.codePointCount(0, text.length) > 10_000) return false
    var hasContent = false
    for (point in text.codePoints().toArray()) {
        if (point in 0xD800..0xDFFF) return false
        if (!Character.isWhitespace(point) && !Character.isSpaceChar(point) && point != 0x85) hasContent = true
    }
    return hasContent
}

internal class WatchWorkspace(
    private val store: ConnectionStore,
    private val outbox: Outbox,
    private val allowDebugHttp: Boolean = BuildConfig.DEBUG,
    private val io: CoroutineDispatcher = Dispatchers.IO,
    private val beginDraft: () -> CaptureDraft = { CaptureDraft.begin() },
) : ViewModel() {
    private var connection: DeviceConnection? = null
    private var queueObserver: Job? = null
    private var delegatedInput: InputAttempt? = null

    var busy by mutableStateOf(false)
        private set
    var url by mutableStateOf<String?>(null)
        private set
    var connectionNotice by mutableStateOf<WatchNotice?>(null)
        private set
    var connectionAddress by mutableStateOf("")
        private set
    var connectionToken by mutableStateOf("")
        private set
    var notice by mutableStateOf<WatchNotice?>(null)
        private set
    var activeInput by mutableStateOf<InputAttempt?>(null)
        private set
    var textFallback by mutableStateOf(false)
        private set
    var inlineText by mutableStateOf(false)
        private set
    var inlineDraft by mutableStateOf("")
        private set
    var review by mutableStateOf<WatchReview?>(null)
        private set
    var pending by mutableStateOf(emptyList<QueuedCapture>())
        private set
    var lastReceipt by mutableStateOf<UUID?>(null)
        private set
    var deliveryNotice by mutableStateOf<WatchNotice?>(null)
        private set
    var discardId by mutableStateOf<UUID?>(null)
        private set

    val authBlocked: Boolean get() = pending.any { it.failure == QueueFailure.AUTH }
    val canSend: Boolean
        get() {
            val draft = review ?: return false
            val owner = connection ?: return false
            return draft.input.scope == null || draft.input.scope == owner.scope
        }

    fun deliveryLabel(row: QueuedCapture): String = if (row.terminal || authBlocked) "Blocked" else "Pending"

    init {
        work {
            storeAction("Enter the connection again.") {
                withContext(io) { store.load() }?.let {
                    check(it.role == DeviceRole.CAPTURE)
                    connect(it)
                }
            }
        }
    }

    fun delegateInput(type: CaptureMethod): Boolean {
        if (busy || activeInput != null || review != null || delegatedInput != null) return false
        if (type == CaptureMethod.TEXT && !textFallback) return false
        val attempt = InputAttempt(beginDraft(), type, connection?.scope)
        activeInput = attempt
        delegatedInput = attempt
        notice = null
        return true
    }

    fun speechResult(code: Int, results: List<String>?) {
        if (!finishDelegation(CaptureMethod.DICTATION)) return
        if (code == Activity.RESULT_OK) {
            receiveInput(CaptureMethod.DICTATION, results?.firstOrNull { it.isNotBlank() })
            return
        }
        val message = when (code) {
            Activity.RESULT_CANCELED -> "Speech canceled."
            RecognizerIntent.RESULT_NO_MATCH -> "No speech recognized."
            RecognizerIntent.RESULT_NETWORK_ERROR -> "Speech provider needs a connection."
            RecognizerIntent.RESULT_AUDIO_ERROR -> "Speech provider could not use the microphone."
            else -> "The speech provider failed."
        }
        endInput(CaptureMethod.DICTATION, message, error = code != Activity.RESULT_CANCELED)
    }

    fun speechLaunchFailed(permissionDenied: Boolean) {
        if (!finishDelegation(CaptureMethod.DICTATION)) return
        val message = if (permissionDenied) "Permission to open the speech provider was denied."
        else "Speech provider unavailable."
        endInput(CaptureMethod.DICTATION, message, error = true)
    }

    fun keyboardResult(code: Int, text: String? = null) {
        if (!finishDelegation(CaptureMethod.TEXT)) return
        when {
            code == Activity.RESULT_CANCELED -> endInput(CaptureMethod.TEXT, "Text entry canceled.")
            code == Activity.RESULT_OK && text != null -> receiveInput(CaptureMethod.TEXT, text)
            else -> inlineText = true
        }
    }

    private fun finishDelegation(type: CaptureMethod): Boolean {
        val attempt = delegatedInput?.takeIf { it.type == type } ?: return false
        delegatedInput = null
        return activeInput === attempt
    }

    private fun receiveInput(type: CaptureMethod, text: String?) {
        val attempt = activeInput?.takeIf { it.type == type } ?: return
        activeInput = null
        inlineText = false
        inlineDraft = ""
        if (text == null || !validWatchText(text)) {
            if (type == CaptureMethod.DICTATION) textFallback = true
            val message = if (type == CaptureMethod.DICTATION) "No usable transcript."
            else "Enter some text and try again."
            notice = WatchNotice(message, error = true)
            return
        }
        if (type == CaptureMethod.DICTATION) textFallback = false
        review = WatchReview(attempt, raw = text, text = text)
    }

    private fun endInput(type: CaptureMethod, message: String, error: Boolean = false) {
        if (activeInput?.type != type) return
        activeInput = null
        inlineText = false
        inlineDraft = ""
        if (type == CaptureMethod.DICTATION) textFallback = true
        notice = WatchNotice(message, error)
    }

    fun cancelInput() {
        activeInput?.let { endInput(it.type, "Input canceled.") }
    }

    fun reviewInlineText() {
        if (inlineText && validWatchText(inlineDraft)) receiveInput(CaptureMethod.TEXT, inlineDraft)
    }

    fun changeInlineText(text: String) {
        inlineDraft = text
    }

    fun changeReview(text: String) {
        review = review?.copy(text = text)
    }

    fun cancelReview() {
        if (busy) return
        review = null
        notice = WatchNotice("Draft canceled.")
    }

    fun sendReview() = work {
        var draft = review?.takeIf { validWatchText(it.text) } ?: return@work
        val owner = connection
        if (owner == null) {
            notice = WatchNotice("Set up Connection to save. Your draft is still open.", true)
            return@work
        }
        if (!canSend) {
            notice = WatchNotice("Restore this draft’s connection to send.", true)
            return@work
        }
        // Once a send is attempted, even an ambiguous storage error must not let the draft cross scopes.
        if (draft.input.scope == null) {
            draft = draft.copy(input = draft.input.copy(scope = owner.scope))
            review = draft
        }
        queueAction("Could not save on watch. Your draft is still open.") {
            val payload = draft.payload()
            outbox.enqueue(owner, payload)
            review = null
            notice = WatchNotice("Saved on watch.")
        }
    }

    fun retryPending() = work {
        val owner = connection ?: return@work
        if (pending.none { !it.terminal }) return@work
        queueAction("Could not schedule sync. Try again.", onError = { deliveryNotice = it }) {
            outbox.retry(owner)
            deliveryNotice = WatchNotice("Retry queued.")
        }
    }

    fun confirmDiscard(id: UUID?) {
        if (!busy) discardId = id?.takeIf { candidate -> pending.any { it.payload.id == candidate } }
    }

    fun discardPending() = work {
        val owner = connection ?: return@work
        val id = discardId?.takeIf { candidate -> pending.any { it.payload.id == candidate } } ?: return@work
        queueAction("Could not discard this copy. Try again.", onError = { deliveryNotice = it }) {
            outbox.discard(owner, listOf(id))
            discardId = null
            deliveryNotice = WatchNotice("Watch copy discarded.")
        }
    }

    fun openConnection() {
        connectionAddress = url.orEmpty()
        connectionToken = ""
    }

    fun changeConnectionAddress(address: String) {
        connectionAddress = address
    }

    fun changeConnectionToken(token: String) {
        connectionToken = token
    }

    fun closeConnection() {
        connectionAddress = ""
        connectionToken = ""
        connectionNotice = null
    }

    fun saveConnection(address: String, token: String, onSaved: () -> Unit) = work {
        connectionNotice = null
        val destination = address.trim().removeSuffix("/")
        val connection = try {
            DeviceConnection(destination, token.trim(), allowDebugHttp).also {
                require(it.role == DeviceRole.CAPTURE) { "Enter a capture-only device token." }
            }
        } catch (error: IllegalArgumentException) {
            connectionNotice = WatchNotice(error.message ?: "Check the URL and token.", error = true)
            return@work
        }
        storeAction("Could not save connection.") {
            withContext(io) { store.save(connection) }
            connect(connection)
            notice = WatchNotice("Connection saved.")
            onSaved()
        }
    }

    fun forgetConnection(onForgotten: () -> Unit) = work {
        storeAction("Could not remove connection.") {
            withContext(io) { store.forget() }
            connect(null)
            notice = WatchNotice("Connection removed.")
            onForgotten()
        }
    }

    private fun connect(owner: DeviceConnection?) {
        queueObserver?.cancel()
        connection = owner
        url = owner?.url
        connectionNotice = null
        pending = emptyList()
        lastReceipt = null
        discardId = null
        deliveryNotice = null
        if (owner != null) queueObserver = viewModelScope.launch {
            outbox.observe(owner).catch {
                deliveryNotice = WatchNotice("Could not read saved captures.", true)
            }.collect { snapshot ->
                if (lastReceipt != snapshot.lastSynced || pending != snapshot.pending) deliveryNotice = null
                pending = snapshot.pending
                lastReceipt = snapshot.lastSynced
                if (discardId != null && pending.none { it.payload.id == discardId }) discardId = null
            }
        }
    }

    private suspend fun storeAction(message: String, action: suspend () -> Unit) {
        try {
            action()
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            connectionNotice = WatchNotice(message, error = true)
        }
    }

    private suspend fun queueAction(
        message: String,
        onError: (WatchNotice) -> Unit = { notice = it },
        action: suspend () -> Unit,
    ) {
        try {
            action()
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            onError(WatchNotice(message, true))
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
