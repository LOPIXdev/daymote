package dev.lopix.daymote.wear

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
import dev.lopix.daymote.nativecapture.QueuedCapture
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal data class InputAttempt(val draft: CaptureDraft, val type: CaptureMethod)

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
    private var lastSynced: UUID? = null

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
    var inlineText by mutableStateOf(false)
        private set
    var inlineDraft by mutableStateOf("")
        private set
    var review by mutableStateOf<WatchReview?>(null)
        private set
    var pending by mutableStateOf(emptyList<QueuedCapture>())
        private set

    init {
        work {
            storeAction("Enter the connection again.") {
                withContext(io) { store.load() }?.let(::connect)
            }
        }
    }

    fun startInput(type: CaptureMethod): Boolean {
        if (activeInput != null || review != null) return false
        activeInput = InputAttempt(beginDraft(), type)
        notice = null
        return true
    }

    fun receiveInput(type: CaptureMethod, text: String?) {
        val attempt = activeInput?.takeIf { it.type == type } ?: return
        activeInput = null
        inlineText = false
        inlineDraft = ""
        if (text == null || !validWatchText(text)) {
            val message = if (type == CaptureMethod.DICTATION) "No usable transcript. Try again or type."
            else "Enter some text and try again."
            notice = WatchNotice(message, error = true)
            return
        }
        review = WatchReview(attempt, raw = text, text = text)
    }

    fun endInput(type: CaptureMethod, message: String, error: Boolean = false) {
        if (activeInput?.type != type) return
        activeInput = null
        inlineText = false
        inlineDraft = ""
        notice = WatchNotice(message, error)
    }

    fun useInlineText() {
        if (activeInput?.type == CaptureMethod.TEXT) inlineText = true
    }

    fun changeInlineText(text: String) {
        inlineDraft = text
    }

    fun changeReview(text: String) {
        review = review?.copy(text = text)
    }

    fun cancelReview() {
        review = null
        notice = WatchNotice("Draft canceled.")
    }

    fun saveReview() = work {
        val draft = review?.takeIf { validWatchText(it.text) } ?: return@work
        val owner = connection
        if (owner == null) {
            notice = WatchNotice("Set up Connection to save. Your draft is still open.", true)
            return@work
        }
        queueAction("Could not save on watch. Your draft is still open.") {
            val payload = draft.payload()
            outbox.enqueue(owner, payload)
            review = null
            notice = WatchNotice(if (lastSynced == payload.id) "Synced" else "Saved on watch · Pending")
        }
    }

    fun retryPending() = work {
        val owner = connection ?: return@work
        queueAction("Could not schedule sync. Try again.") {
            outbox.retry(owner)
            if (pending.any { !it.terminal }) notice = WatchNotice("Retry queued.")
        }
    }

    fun discardPending(ids: List<UUID>) = work {
        val owner = connection ?: return@work
        queueAction("Could not discard pending copies. Try again.") {
            outbox.discard(owner, ids)
            notice = WatchNotice("Pending copies discarded.")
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
        lastSynced = null
        if (owner != null) queueObserver = viewModelScope.launch {
            outbox.observe(owner).catch { notice = WatchNotice("Could not read pending drops.", true) }.collect { snapshot ->
                pending = snapshot.pending
                if (snapshot.lastSynced != null && snapshot.lastSynced != lastSynced && pending.isEmpty()) {
                    notice = WatchNotice("Synced")
                }
                lastSynced = snapshot.lastSynced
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

    private suspend fun queueAction(message: String, action: suspend () -> Unit) {
        try {
            action()
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            notice = WatchNotice(message, true)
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
