package dev.lopix.daymote.nativecapture

import android.content.Context
import androidx.test.platform.app.InstrumentationRegistry
import androidx.work.BackoffPolicy
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.await
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ManualRetryTest {
    @Test
    fun manualRetryReplacesWorkInBackoff() {
        runBlocking {
            val context = InstrumentationRegistry.getInstrumentation().targetContext
            val manager = WorkManager.getInstance(context)
            val runtime = NativeRuntime.get(context)
            assertNull(runtime.connections.load())
            val token = "dm1.${"a".repeat(32)}.phone.${"b".repeat(32)}.${"t".repeat(43)}"
            val connection = DeviceConnection("https://example.invalid/api/v1", token, false)
            val previous = OneTimeWorkRequestBuilder<BackoffProbeWorker>()
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 5, TimeUnit.MINUTES)
                .build()
            try {
                runtime.connections.save(connection)
                assertEquals(connection, runtime.connections.load())
                val replacement = DeviceConnection(connection.url, token.substringBeforeLast('.') + "." + "z".repeat(43), false)
                runtime.connections.save(replacement)
                assertEquals(replacement, runtime.connections.load())
                assertEquals(connection.scope, replacement.scope)
                manager.enqueueUniqueWork(WORK_NAME, ExistingWorkPolicy.REPLACE, previous).await()
                val backedOff = withTimeout(20_000) {
                    manager.getWorkInfoByIdFlow(previous.id).filterNotNull().first {
                        it.state == WorkInfo.State.ENQUEUED && it.runAttemptCount == 1
                    }
                }
                assertTrue(backedOff.nextScheduleTimeMillis > System.currentTimeMillis() + 60_000)

                runtime.retry(replacement)

                val requests = withTimeout(10_000) {
                    manager.getWorkInfosForUniqueWorkFlow(WORK_NAME).first { work ->
                        work.any { it.id != previous.id }
                    }
                }
                assertEquals("Unique work states: ${requests.map(WorkInfo::state)}", 1, requests.size)
                assertTrue(requests.single().state != WorkInfo.State.BLOCKED)
            } finally {
                manager.cancelUniqueWork(WORK_NAME).await()
                runtime.connections.forget()
            }
        }
    }

    private companion object { const val WORK_NAME = "daymote-outbox" }
}

class BackoffProbeWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result = Result.retry()
}
