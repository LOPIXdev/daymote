package dev.lopix.daymote.nativecapture

import android.content.Context
import android.content.pm.ApplicationInfo
import android.database.sqlite.SQLiteException
import android.util.Log
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.await
import dev.lopix.daymote.core.CaptureApiException
import dev.lopix.daymote.core.DeviceRole
import dev.lopix.daymote.core.MediaCancellation
import dev.lopix.daymote.core.MemoryCreate
import java.io.IOException
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

class NativeRuntime private constructor(private val context: Context) : Outbox, MediaOutbox {
    private val debuggable = context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
    private val wear = context.packageName == "dev.lopix.daymote.wear"
    private val connectionRevision = MutableStateFlow(0L)
    private val connectionStore = KeystoreConnectionStore(
        context, "daymote.${context.packageName.substringAfterLast('.')}.connection",
        debuggable,
    )
    val connections: ConnectionStore = object : ConnectionStore {
        override fun load() = connectionStore.load()?.also(::checkRole)
        override fun save(connection: DeviceConnection) {
            checkRole(connection)
            connectionStore.save(connection)
            connectionRevision.update { it + 1 }
        }
        override fun forget() {
            connectionStore.forget()
            connectionRevision.update { it + 1 }
        }
    }

    private fun checkRole(connection: DeviceConnection) {
        require(!wear || connection.role == DeviceRole.CAPTURE) { "Wear requires a capture-only token." }
    }
    private val queue = SqliteQueue(context)
    private val draining = Mutex()
    private val mediaDraining = Mutex()
    private val mediaControl = Any()
    private val mediaStops = mutableMapOf<Pair<String, UUID>, Int>()
    private var activeMedia: Pair<Pair<String, UUID>, MediaCancellation>? = null
    private val mediaProgress = MutableStateFlow<ActiveProgress?>(null)

    override fun observe(connection: DeviceConnection) = queue.revision
        .map { queue.snapshot(connection.scope) }.flowOn(Dispatchers.IO)

    override suspend fun enqueue(connection: DeviceConnection, capture: MemoryCreate) = withContext(Dispatchers.IO) {
        queue.enqueue(connection.scope, capture)
        trace("queue_committed")
        // A successor covers a write that lands after an active worker's final read.
        schedule(ExistingWorkPolicy.APPEND_OR_REPLACE)
    }

    override suspend fun retry(connection: DeviceConnection) = withContext(Dispatchers.IO) {
        draining.withLock {
            check(loadConnection() == connection) { "The active connection changed." }
            // A successor would wait behind the previous request's backoff.
            schedule(ExistingWorkPolicy.REPLACE, required = true)
            // Keep the authorization pause if WorkManager could not accept the replacement.
            queue.clearAuth(connection.scope)
        }
    }

    override suspend fun discard(connection: DeviceConnection, ids: List<UUID>) = withContext(Dispatchers.IO) {
        draining.withLock { queue.discard(connection.scope, ids) }
    }

    override fun observeMedia(connection: DeviceConnection) = combine(queue.revision, mediaProgress, connectionRevision) { _, progress, _ ->
        if (loadConnection() == connection) queue.mediaSnapshot(connection.scope, progress) else MediaSnapshot(emptyList())
    }.flowOn(Dispatchers.IO)

    override suspend fun enqueueMedia(connection: DeviceConnection, draft: MemoryCreate, inputs: List<MediaInput>) =
        withContext(Dispatchers.IO) {
            val identity = draft.copy(transcriptSegments = draft.transcriptSegments.toList())
            val sources = inputs.toList()
            check(loadConnection() == connection) { "The active connection changed." }
            val generation = connectionRevision.value
            queue.enqueueMedia(connection.scope, identity, sources) {
                ensureActive()
                check(connectionRevision.value == generation) { "The active connection changed." }
            }
            if (loadConnection() == connection) schedule(ExistingWorkPolicy.APPEND_OR_REPLACE, media = true)
        }

    override suspend fun retryMedia(connection: DeviceConnection, id: UUID) = mutateMedia(connection, id) { job ->
        if (job.state != MediaState.BLOCKED) {
            for (paused in queue.mediaJobs(connection.scope).filter { it.state == MediaState.AUTH_PAUSED && it.memory.id != id }) {
                queue.updateMedia(paused.copy(state = MediaState.PENDING, authKey = null, failure = null, failedAsset = null))
            }
            queue.updateMedia(job.copy(state = MediaState.PENDING, authKey = null, failure = null, failedAsset = null))
            schedule(ExistingWorkPolicy.REPLACE, required = true, media = true)
        }
    }

    override suspend fun cancelMedia(connection: DeviceConnection, id: UUID) = mutateMedia(connection, id) { job ->
        if (job.state != MediaState.BLOCKED) {
            queue.updateMedia(job.copy(state = MediaState.CANCELLED, authKey = null, failure = null, failedAsset = null))
        }
    }

    override suspend fun discardMedia(connection: DeviceConnection, id: UUID) = mutateMedia(connection, id) { job ->
        queue.discardMedia(job)
    }

    private suspend fun mutateMedia(connection: DeviceConnection, id: UUID, operation: suspend (MediaJob) -> Unit): Unit =
        withContext(Dispatchers.IO) {
            check(loadConnection() == connection) { "The active connection changed." }
            val key = connection.scope to id
            synchronized(mediaControl) {
                mediaStops[key] = (mediaStops[key] ?: 0) + 1
                activeMedia?.takeIf { it.first == key }?.second?.cancel()
            }
            try {
                mediaDraining.withLock {
                    check(loadConnection() == connection) { "The active connection changed." }
                    queue.mediaJobs(connection.scope).find { it.memory.id == id }?.let { operation(it) }
                }
            } finally {
                synchronized(mediaControl) {
                    val remaining = mediaStops.getValue(key) - 1
                    if (remaining == 0) mediaStops.remove(key) else mediaStops[key] = remaining
                }
            }
        }

    suspend fun resume() = withContext(Dispatchers.IO) {
        val connection = loadConnection() ?: return@withContext
        val entries = try {
            queue.snapshot(connection.scope).pending
        } catch (error: SQLiteException) {
            trace("queue_read_failed type=${error.javaClass.simpleName}")
            return@withContext
        }
        if (entries.any { !it.terminal } && entries.none { it.failure == QueueFailure.AUTH }) {
            schedule(ExistingWorkPolicy.KEEP)
        }
        val media = try {
            queue.reapMedia()
            queue.mediaJobs(connection.scope)
        } catch (error: SQLiteException) {
            trace("media_queue_read_failed type=${error.javaClass.simpleName}")
            return@withContext
        }
        if (media.any { it.state != MediaState.BLOCKED && it.state != MediaState.CANCELLED } &&
            media.none { it.state == MediaState.AUTH_PAUSED && it.authKey == connection.mediaAuthKey }) {
            schedule(ExistingWorkPolicy.KEEP, media = true)
        }
    }

    private suspend fun schedule(policy: ExistingWorkPolicy, required: Boolean = false, media: Boolean = false) {
        val builder = if (media) OneTimeWorkRequestBuilder<MediaSyncWorker>() else OneTimeWorkRequestBuilder<DropSyncWorker>()
        val request = builder
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build()
        // The queue is already committed. If scheduling is unavailable, resume checks it again.
        try {
            WorkManager.getInstance(context).enqueueUniqueWork(if (media) MEDIA_WORK_NAME else WORK_NAME, policy, request).await()
            trace("work_requested policy=${policy.name}")
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            trace("schedule_failed policy=${policy.name} type=${error.javaClass.simpleName}")
            if (required) throw error
        }
    }

    internal suspend fun drain(): Boolean = withContext(Dispatchers.IO) {
        draining.withLock {
            val connection = loadConnection()
            if (connection == null) {
                trace("worker_no_connection")
                return@withLock false
            }
            val api = connection.client()
            drainQueue(queue, connection.scope, stillActive = {
                ensureActive()
                loadConnection() == connection
            }, verify = { api.verifyEnrollment() }, create = { payload ->
                try {
                    trace("post_started")
                    api.create(payload)
                    trace("post_ack_validated")
                } catch (error: CaptureApiException) {
                    trace("post_http_failure status=${error.status}")
                    throw error
                } catch (error: IOException) {
                    trace("post_io_failure type=${error.javaClass.simpleName}")
                    throw error
                }
            })
        }
    }

    internal suspend fun drainMediaJobs(): Boolean = withContext(Dispatchers.IO) {
        val result = mediaDraining.withLock {
            val connection = loadConnection() ?: return@withLock MediaDrain.DONE
            coroutineScope {
                val cancellation = MediaCancellation()
                val watch = launch {
                    try {
                        connectionRevision.collect {
                            if (loadConnection() != connection) cancellation.cancel()
                        }
                    } finally {
                        cancellation.cancel()
                    }
                }
                try {
                    drainMedia(queue, connection.scope, connection.mediaAuthKey, connection.client(), cancellation, {
                        ensureActive()
                        loadConnection() == connection
                    }, select = { job ->
                        val key = job.scope to job.memory.id
                        synchronized(mediaControl) {
                            if (key in mediaStops) false else {
                                activeMedia = key to cancellation
                                mediaProgress.value = ActiveProgress(job.scope, job.memory.id)
                                true
                            }
                        }
                    }, progress = { mediaProgress.value = it })
                } finally {
                    watch.cancel()
                    synchronized(mediaControl) { activeMedia = null }
                    mediaProgress.value = null
                }
            }
        }
        if (result == MediaDrain.CONTINUE) schedule(ExistingWorkPolicy.APPEND_OR_REPLACE, media = true, required = true)
        result == MediaDrain.RETRY
    }

    private fun loadConnection(): DeviceConnection? = try {
        connections.load()
    } catch (error: Exception) {
        trace("connection_load_failed type=${error.javaClass.simpleName}")
        null
    }

    internal fun trace(event: String) {
        if (debuggable) Log.d("DaymoteSync", event)
    }

    companion object {
        private const val WORK_NAME = "daymote-outbox"
        private const val MEDIA_WORK_NAME = "daymote-media-outbox"
        private var instance: NativeRuntime? = null

        @Synchronized
        fun get(context: Context): NativeRuntime = instance ?: NativeRuntime(context.applicationContext).also { instance = it }
    }
}

class MediaSyncWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val runtime = NativeRuntime.get(applicationContext)
        return try {
            if (runtime.drainMediaJobs()) Result.retry() else Result.success()
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            runtime.trace("media_worker_failure type=${error.javaClass.simpleName}")
            Result.retry()
        }
    }
}

class DropSyncWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val runtime = NativeRuntime.get(applicationContext)
        runtime.trace("worker_started attempt=${runAttemptCount + 1}")
        return try {
            val retry = runtime.drain()
            runtime.trace("worker_finished retry=$retry")
            if (retry) Result.retry() else Result.success()
        } catch (error: SQLiteException) {
            runtime.trace("worker_database_failure type=${error.javaClass.simpleName}")
            Result.retry()
        }
    }
}
