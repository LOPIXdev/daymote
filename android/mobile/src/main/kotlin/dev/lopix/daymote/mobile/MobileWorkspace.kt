package dev.lopix.daymote.mobile

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dev.lopix.daymote.core.CaptureApi
import dev.lopix.daymote.core.CaptureApiException
import dev.lopix.daymote.core.CaptureDraft
import dev.lopix.daymote.core.DeviceRole
import dev.lopix.daymote.core.JournalDay
import dev.lopix.daymote.core.MediaKind
import dev.lopix.daymote.core.ReaderMediaAsset
import dev.lopix.daymote.core.MemoryRecord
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
import java.time.LocalDate
import java.time.ZoneId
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

internal enum class JournalProblem(val message: String) {
    OFFLINE("Could not reach Daymote. Check your connection."),
    UNVERIFIED("Could not verify the journal response."),
    UNAVAILABLE("Daymote could not load this day."),
    AUTH("Access denied. Update the phone device token in Connection."),
}

internal data class VoiceAttempt(
    val round: Long,
    val draft: CaptureDraft,
    val engine: SpeechEngine,
    val language: SpeechLanguage,
    val phase: VoicePhase = VoicePhase.PERMISSION,
    val partial: String? = null,
)

internal data class EntryEdit(val base: MemoryRecord, val text: String) {
    val id: UUID get() = base.id
}

/** Reuses a revision ID only for an identical retry, so a lost reply can be confirmed by reading it back. */
private data class RevisionAttempt(val memoryId: UUID, val revisionId: UUID, val text: String, val version: Long)

internal class MobileWorkspace(
    private val store: ConnectionStore,
    private val outbox: Outbox,
    private val allowDebugHttp: Boolean = BuildConfig.DEBUG,
    private val io: CoroutineDispatcher = Dispatchers.IO,
    private val beginDraft: () -> CaptureDraft = { CaptureDraft.begin() },
    private val today: (ZoneId) -> LocalDate = { LocalDate.now(it) },
    mediaFactory: ((kotlinx.coroutines.CoroutineScope) -> MediaCapture)? = null,
) : ViewModel() {
    val media = mediaFactory?.invoke(viewModelScope)
    private var connection by mutableStateOf<DeviceConnection?>(null)
    private var revisionAttempt: RevisionAttempt? = null
    private var queueObserver: Job? = null
    private var journalRefresh: Job? = null
    private var journalVisible = false
    private var client: CaptureApi? = null
    private var voiceRound = 0L
    private var draftScope: String? = null
    private var lastSaved: UUID? = null
    private var lastSynced: UUID? = null
    private var selectedDate by mutableStateOf<LocalDate?>(null)
    private var loadedDay by mutableStateOf<LocalDate?>(null)

    var busy by mutableStateOf(false)
        private set
    var url by mutableStateOf<String?>(null)
        private set
    var connectionVersion by mutableStateOf(0L)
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
    var queueStatus by mutableStateOf<String?>(null)
        private set
    var captureStatus by mutableStateOf<String?>(null)
        private set
    var zone by mutableStateOf(defaultJournalZone)
        private set
    val day: LocalDate get() = selectedDate ?: today(zone)
    val isToday: Boolean get() = day == today(zone)
    val draftLocked: Boolean get() = draftScope != null && draftScope != connection?.scope
    private var loadedRecords by mutableStateOf<List<MemoryRecord>?>(null)
    val records: List<MemoryRecord>? get() = loadedRecords.takeIf { loadedDay == day }
    var journalLoading by mutableStateOf(false)
        private set
    var journalProblem by mutableStateOf<JournalProblem?>(null)
        private set
    var editError by mutableStateOf<String?>(null)
        private set
    var edit by mutableStateOf<EntryEdit?>(null)
        private set
    var journalView by mutableStateOf(JournalView.ORIGINAL)
        private set
    var deleteError by mutableStateOf<String?>(null)
        private set
    var journalNotice by mutableStateOf<String?>(null)
        private set
    // Read by player threads; mirrors connectionVersion so a reader from a replaced connection stops sending.
    @Volatile private var activeConnection = 0L

    init {
        media?.onAuthorizationPaused = ::lockJournal
        work {
            storeAction("Could not read the saved connection. Enter it again.") {
                val saved = withContext(io) { store.load() }
                if (saved?.role == DeviceRole.PHONE) connect(saved)
                else if (saved != null) settingsStatus = "Enter a phone device token."
            }
            // Recover a persisted media review and any camera result even when no usable connection loads.
            if (connection == null && connectionVersion == 0L) media?.bind(null)
        }
    }

    fun changeText(text: String) {
        if (voice != null || busy || draftLocked) return
        val draft = editor.draft ?: if (text.isEmpty()) null else beginDraft().also { draftScope = connection?.scope }
        editor = editor.copy(draft = draft, text = text)
        captureStatus = null
        voiceError = null
    }

    fun clearDraft() {
        if (voice != null || busy) return
        resetDraft()
        captureStatus = null
    }

    private fun resetDraft() {
        editor = CaptureEditor()
        draftScope = null
        voiceError = null
        offerSystemSpeech = false
    }

    fun beginVoice(engine: SpeechEngine, language: SpeechLanguage): VoiceAttempt? {
        if (busy || draftLocked || voice != null || !editor.canSpeak || media?.ownsMicrophone == true) return null
        if (editor.segments.isEmpty()) resetDraft()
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
        val segments = editor.segments + text
        val original = segments.joinToString("\n")
        val previous = editor.text
        val reviewed = if (editor.segments.isEmpty() || previous == editor.original) original else {
            val needsSpace = previous.isNotEmpty() && !previous.last().isWhitespace() && !text.first().isWhitespace()
            val separator = if (needsSpace) " " else ""
            previous + separator + text
        }
        if (!validText(original) || !validText(reviewed)) {
            voiceError = "This round would exceed 10,000 characters. The previous transcript is still available."
            return
        }
        if (editor.draft == null) draftScope = connection?.scope
        editor = CaptureEditor(attempt.draft, reviewed, segments)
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

    fun microphoneDenied(round: Long) {
        voiceFailed(round, "Microphone access is needed to speak. You can type instead.")
    }

    fun saveDraft() = work {
        if (voice != null || draftLocked) return@work
        val payload = editor.payload() ?: return@work
        val owner = connection
        if (owner == null) {
            captureStatus = "Set up Connection to save. Your draft is still open."
            return@work
        }
        queueAction("Could not save on this device. Your draft is still open.") {
            draftScope = owner.scope
            outbox.enqueue(owner, payload)
            resetDraft()
            lastSaved = payload.id
            captureStatus = if (lastSynced == payload.id) "Synced" else "Saved on device · Pending"
        }
    }

    fun retryPending() = work {
        val owner = connection ?: return@work
        queueStatus = null
        queueAction("Could not schedule sync. Try again.", report = { queueStatus = it }) {
            outbox.retry(owner)
            if (pending.any { !it.terminal }) queueStatus = "Retry queued."
        }
    }

    fun discardPending(id: UUID, version: Long) = work {
        if (version != connectionVersion || pending.none { it.payload.id == id }) return@work
        val owner = connection ?: return@work
        queueStatus = null
        queueAction("Could not discard the pending copy. Try again.", report = { queueStatus = it }) {
            outbox.discard(owner, listOf(id))
            if (lastSaved == id && lastSynced != id) captureStatus = null
            queueStatus = "Pending copy discarded."
        }
    }

    fun saveConnection(address: String, token: String, onSaved: () -> Unit = {}) = work {
        settingsStatus = null
        val destination = address.trim().removeSuffix("/")
        val connection = try {
            DeviceConnection(destination, token.trim(), allowDebugHttp).also {
                require(it.role == DeviceRole.PHONE) { "Enter a phone device token." }
            }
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
        cancelJournalRefresh()
        queueObserver?.cancel()
        voice = null
        voiceError = null
        offerSystemSpeech = false
        connectionVersion++
        activeConnection = connectionVersion
        connection = owner
        media?.bind(owner)
        client = owner?.client()
        url = owner?.url
        edit = null
        journalView = JournalView.ORIGINAL
        editError = null
        deleteError = null
        journalNotice = null
        revisionAttempt = null
        zone = defaultJournalZone
        selectedDate = null
        clearJournal()
        journalProblem = null
        captureStatus = null
        queueStatus = null
        pending = emptyList()
        lastSynced = null
        lastSaved = null
        if (owner != null) queueObserver = viewModelScope.launch {
            var observed = false
            outbox.observe(owner).catch { queueStatus = "Could not read pending entries." }.collect { snapshot ->
                // A failure recorded before this connection was applied may belong to a replaced token. The journal read
                // decides current access then; only a rejection observed under this connection locks the day.
                val newlyBlocked = observed && pending.none { it.failure == QueueFailure.AUTH } &&
                    snapshot.pending.any { it.failure == QueueFailure.AUTH }
                observed = true
                pending = snapshot.pending
                val newReceipt = snapshot.lastSynced != null && snapshot.lastSynced != lastSynced
                if (newReceipt && snapshot.lastSynced == lastSaved) {
                    captureStatus = "Synced"
                }
                lastSynced = snapshot.lastSynced
                if (newlyBlocked) {
                    lockJournal()
                } else if (newReceipt && journalProblem != JournalProblem.AUTH) {
                    refreshJournalIfVisible()
                }
            }
        }
        refreshJournalIfVisible()
    }

    fun openJournal() {
        journalVisible = true
        refreshJournal()
    }

    fun closeJournal() {
        journalVisible = false
        cancelJournalRefresh()
        cancelEdit()
    }

    fun refreshJournalIfVisible() {
        if (journalVisible) refreshJournal()
    }

    fun moveDay(offset: Long) = selectDay(day.plusDays(offset))

    fun selectToday() = selectDay(null)

    private fun selectDay(date: LocalDate?) {
        journalNotice = null
        selectedDate = date
        clearJournal()
        cancelEdit()
        refreshJournal()
    }

    fun refreshJournal() {
        val api = client ?: return
        cancelJournalRefresh()
        val requested = day
        val followToday = selectedDate == null
        journalRefresh = viewModelScope.launch(start = CoroutineStart.UNDISPATCHED) {
            journalLoading = true
            try {
                val (date, result) = readJournal {
                    val first = api.readJournalDay(requested)
                    val correctDay = if (followToday) today(first.zone) else requested
                    if (correctDay == requested) requested to first
                    else correctDay to api.readJournalDay(correctDay).also {
                        if (it.zone != first.zone) throw ProtocolException("The journal timezone changed during refresh.")
                    }
                }
                zone = result.zone
                loadedDay = date
                loadedRecords = result.items
                journalProblem = null
            } catch (error: IOException) {
                currentCoroutineContext().ensureActive()
                if (error is CaptureApiException && error.status in listOf(401, 403)) {
                    clearJournal()
                    cancelEdit()
                    journalProblem = JournalProblem.AUTH
                } else if (journalProblem != JournalProblem.AUTH) {
                    journalProblem = when (error) {
                        is CaptureApiException -> JournalProblem.UNAVAILABLE
                        is ProtocolException, is SSLException -> JournalProblem.UNVERIFIED
                        else -> JournalProblem.OFFLINE
                    }
                }
            } finally {
                // A cancelled read may unwind after another day or connection has started loading.
                if (currentCoroutineContext()[Job] == journalRefresh || journalRefresh == null) journalLoading = false
            }
        }
    }

    private suspend fun readJournal(read: () -> Pair<LocalDate, JournalDay>): Pair<LocalDate, JournalDay> =
        try {
            withContext(io) { read() }
        } catch (error: IOException) {
            if (!error.isInterruptedRead()) throw error
            delay(300L)
            withContext(io) { read() }
        }

    private fun clearJournal() {
        loadedRecords = null
        loadedDay = null
    }

    private fun lockJournal() {
        cancelJournalRefresh()
        clearJournal()
        cancelEdit()
        journalProblem = JournalProblem.AUTH
    }

    private fun cancelJournalRefresh() {
        journalRefresh?.cancel()
        journalRefresh = null
        journalLoading = false
    }

    /**
     * Reads a whole server photo for display, bounded by its kind's limit, through the current connection. Access
     * denial locks the day like a journal read and returns null; other read failures are thrown to the caller.
     */
    suspend fun loadImage(record: MemoryRecord, asset: ReaderMediaAsset): ByteArray? {
        val api = client ?: return null
        val version = connectionVersion
        if (asset.kind != MediaKind.IMAGE || asset.mimeType !in MediaKind.IMAGE.mimeTypes) return null
        return try {
            withContext(io) { api.readMedia(record.id, asset, MediaKind.IMAGE.maxBytes.toInt()) }
                .takeIf { version == connectionVersion }
        } catch (error: IOException) {
            currentCoroutineContext().ensureActive()
            if (error !is CaptureApiException || error.status !in listOf(401, 403)) throw error
            if (version == connectionVersion) lockJournal()
            null
        }
    }

    /** A bounded random-access reader for server audio or video, valid only while this connection stays active. */
    fun mediaReader(record: MemoryRecord, asset: ReaderMediaAsset): RangeReader? {
        val api = client ?: return null
        if (asset.mimeType !in asset.kind.mimeTypes || asset.sizeBytes <= 0) return null
        val version = connectionVersion
        return RangeReader(asset.sizeBytes) { offset, length ->
            if (activeConnection != version) throw IOException("The connection changed.")
            api.readMediaRange(record.id, asset, offset, length)
        }
    }

    /**
     * Deletes a server memory with the phone's delete grant after the user confirmed. The server tombstones the ID and
     * removes its originals. A failed or unconfirmed request keeps the entry, and a retry is safe because a repeat
     * delete also succeeds.
     */
    fun deleteRecord(record: MemoryRecord, onDeleted: () -> Unit) = work {
        val api = client ?: return@work
        if (records?.contains(record) != true) return@work
        val version = connectionVersion
        deleteError = null
        try {
            withContext(io) { api.delete(record.id) }
            if (version != connectionVersion) return@work
            loadedRecords = loadedRecords?.filterNot { it.id == record.id }
            if (edit?.id == record.id) cancelEdit()
            journalNotice = "Entry deleted from Daymote."
            onDeleted()
        } catch (error: IOException) {
            currentCoroutineContext().ensureActive()
            if (version != connectionVersion) return@work
            if (error is CaptureApiException && error.status in listOf(401, 403)) {
                lockJournal()
                deleteError = "Daymote denied the deletion. Update the phone device token in Connection."
            } else {
                deleteError = "Could not confirm the deletion. The entry may still exist. Check your connection and try again."
            }
        }
    }

    fun startEdit(record: MemoryRecord) {
        if (journalLoading || journalProblem != null || records?.contains(record) != true) return
        if (edit?.id != record.id) edit = EntryEdit(record, record.displayText)
        editError = null
    }

    fun selectJournalView(view: JournalView) { journalView = view }

    fun useLatestEditBase(record: MemoryRecord) {
        if (busy || journalLoading || journalProblem != null || records?.contains(record) != true) return
        val draft = edit?.takeIf { it.id == record.id } ?: return
        edit = draft.copy(base = record)
        editError = null
        revisionAttempt = null
    }

    fun changeEdit(text: String) {
        edit = edit?.copy(text = text)
    }

    fun cancelEdit() {
        edit = null
        editError = null
        revisionAttempt = null
    }

    fun saveEdit(record: MemoryRecord) = work {
        val api = client ?: return@work
        if (journalLoading || journalProblem != null || records?.contains(record) != true) return@work
        val draft = edit?.takeIf { it.id == record.id && validText(it.text) } ?: return@work
        val oldAttempt = revisionAttempt?.takeIf { it.memoryId == record.id && it.text == draft.text && it.version == draft.base.version }
        if (draft.base.version != record.version && oldAttempt == null) {
            editError = "This entry changed elsewhere. Compare the saved text and choose Use latest version as base."
            return@work
        }
        val attempt = oldAttempt ?: RevisionAttempt(record.id, UUID.randomUUID(), draft.text, draft.base.version)
        val connection = connectionVersion
        revisionAttempt = attempt
        editError = null
        try {
            val updated = withContext(io) { api.revise(draft.base, attempt.revisionId, attempt.text) }
            if (connection != connectionVersion) return@work
            loadedRecords = loadedRecords?.map { if (it.id == record.id && it.version <= updated.version) updated else it }
            edit = null
            revisionAttempt = null
            journalNotice = "Revision saved."
        } catch (error: IOException) {
            currentCoroutineContext().ensureActive()
            if (connection != connectionVersion) return@work
            if (error is CaptureApiException && error.status in listOf(401, 403)) lockJournal()
            else editError = apiMessage(error)
        }
    }

    private fun IOException.isInterruptedRead(): Boolean = when (this) {
        is CaptureApiException, is ProtocolException, is SSLException -> false
        else -> generateSequence<Throwable>(this) { it.cause }.any { cause ->
            cause is SocketException || cause is InterruptedIOException || cause is EOFException
        }
    }

    private fun apiMessage(error: IOException): String {
        if (error is CaptureApiException) {
            return when (error.status) {
                404 -> "This entry is no longer in the journal. Refresh to update the list."
                409 -> when (error.detail) {
                    "revision_conflict" -> "This entry changed elsewhere. Refresh to load the latest version."
                    "memory_deleted" -> "This entry was deleted on the server."
                    else -> "The server already has a different entry with this ID."
                }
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

    private suspend fun queueAction(
        message: String,
        report: (String) -> Unit = { captureStatus = it },
        action: suspend () -> Unit,
    ) {
        try {
            action()
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            report(message)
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
