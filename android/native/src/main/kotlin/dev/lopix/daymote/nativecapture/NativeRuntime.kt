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
import dev.lopix.daymote.core.CaptureCreate
import java.io.IOException
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

class NativeRuntime private constructor(private val context: Context) : Outbox {
    private val debuggable = context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
    val connections: ConnectionStore = KeystoreConnectionStore(
        context, "daymote.${context.packageName.substringAfterLast('.')}.connection",
        debuggable,
    )
    private val queue = SqliteQueue(context)
    private val draining = Mutex()

    override fun observe(connection: DeviceConnection) = queue.revision
        .map { queue.snapshot(connection.scope) }.flowOn(Dispatchers.IO)

    override suspend fun enqueue(connection: DeviceConnection, capture: CaptureCreate) = withContext(Dispatchers.IO) {
        queue.enqueue(connection.scope, capture)
        trace("queue_committed")
        // A successor covers a write that lands after an active worker's final read.
        schedule(ExistingWorkPolicy.APPEND_OR_REPLACE)
    }

    override suspend fun retry(connection: DeviceConnection) = withContext(Dispatchers.IO) {
        draining.withLock {
            check(loadConnection() == connection) { "The active connection changed." }
            queue.clearAuth(connection.scope)
            // A successor would wait behind the previous request's backoff.
            schedule(ExistingWorkPolicy.REPLACE, required = true)
        }
    }

    override suspend fun discard(connection: DeviceConnection, ids: List<UUID>) = withContext(Dispatchers.IO) {
        draining.withLock { queue.discard(connection.scope, ids) }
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
    }

    private suspend fun schedule(policy: ExistingWorkPolicy, required: Boolean = false) {
        val request = OneTimeWorkRequestBuilder<DropSyncWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build()
        // The queue is already committed. If scheduling is unavailable, resume checks it again.
        try {
            WorkManager.getInstance(context).enqueueUniqueWork(WORK_NAME, policy, request).await()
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
            }, verify = api::verifyEnrollment, create = { payload ->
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
        private var instance: NativeRuntime? = null

        @Synchronized
        fun get(context: Context): NativeRuntime = instance ?: NativeRuntime(context.applicationContext).also { instance = it }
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
