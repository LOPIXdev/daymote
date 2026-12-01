package dev.lopix.daymote.nativecapture

import android.database.sqlite.SQLiteDatabase
import androidx.test.platform.app.InstrumentationRegistry
import dev.lopix.daymote.core.CaptureDraft
import dev.lopix.daymote.core.CaptureMethod
import dev.lopix.daymote.core.CaptureSource
import dev.lopix.daymote.core.MediaKind
import dev.lopix.daymote.core.MemoryCreate
import java.io.File
import java.time.Instant
import java.util.UUID
import kotlinx.serialization.json.Json
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MediaQueueTest {
    private val context get() = InstrumentationRegistry.getInstrumentation().targetContext
    private val time = Instant.parse("2026-11-29T09:10:01.123456Z")

    @Test
    fun upgradesVersionTwoAndReopensScopedOriginalsThroughInterruptedTransfer() {
        val dbName = "media-test-${UUID.randomUUID()}.db"
        val source = File(context.cacheDir, "fixture-${UUID.randomUUID()}.png")
        val bytes = ByteArray(80 * 1024) { (it % 256).toByte() }
        source.writeBytes(bytes)
        val text = CaptureDraft(UUID.randomUUID(), time).text(CaptureSource.ANDROID, "Existing synthetic text")
        val draft = MemoryCreate(UUID.randomUUID(), CaptureMethod.MEDIA_IMPORT, CaptureSource.ANDROID, time)
        val assetId = UUID.randomUUID()
        val input = MediaInput(assetId, MediaKind.IMAGE, "fixture.png", "image/png", source::inputStream)
        val scope = "synthetic-owner"
        var original: File? = null
        try {
            val file = context.getDatabasePath(dbName).apply { parentFile?.mkdirs() }
            SQLiteDatabase.openOrCreateDatabase(file, null).use { db ->
                db.execSQL("CREATE TABLE pending (scope TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, failure TEXT, PRIMARY KEY (scope, id))")
                db.execSQL("CREATE TABLE acknowledgement (scope TEXT PRIMARY KEY NOT NULL, id TEXT NOT NULL)")
                db.execSQL("CREATE TABLE quarantine (scope TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, failure TEXT, PRIMARY KEY (scope, id))")
                db.execSQL("INSERT INTO pending VALUES (?, ?, ?, NULL)", arrayOf(scope, text.id.toString(), Json.encodeToString(text)))
                db.version = 2
            }
            SqliteQueue(context, dbName).use { queue ->
                assertEquals(text, queue.snapshot(scope).pending.single().payload)
                queue.enqueueMedia(scope, draft, listOf(input)) {}
                queue.enqueueMedia(scope, draft, listOf(input)) {}
                val job = queue.mediaJobs(scope).single()
                original = queue.savedFile(job, assetId)
                assertArrayEquals(bytes, original!!.readBytes())
                queue.updateMedia(job.copy(state = MediaState.UPLOADING))
                assertTrue(source.delete())
            }
            SqliteQueue(context, dbName).use { reopened ->
                reopened.reapMedia()
                val job = reopened.mediaJobs(scope).single()
                assertEquals(draft.id to time, job.memory.id to job.memory.capturedAt)
                assertTrue(reopened.mediaJobs("other-scope").isEmpty())
                assertEquals(MediaState.PENDING, reopened.mediaSnapshot(scope, null).jobs.single().state)
                assertArrayEquals(bytes, reopened.savedFile(job, assetId).readBytes())
                assertNull(reopened.mediaSnapshot(scope, null).lastSynced)
                reopened.acknowledgeMedia(job)
                assertFalse(original!!.exists())
                assertEquals(MediaState.SYNCED, reopened.mediaSnapshot(scope, null).lastSynced?.state)
                assertEquals(text, reopened.snapshot(scope).pending.single().payload)
                assertNull(reopened.snapshot(scope).lastSynced)
            }
            SqliteQueue(context, dbName).use { reopened ->
                assertTrue(reopened.mediaJobs(scope).isEmpty())
                assertEquals(draft.id, reopened.mediaSnapshot(scope, null).lastSynced?.id)
                assertNull(reopened.mediaSnapshot("other-scope", null).lastSynced)
            }
        } finally {
            source.delete()
            original?.delete()
            original?.parentFile?.delete()
            File(context.noBackupFilesDir, "$dbName.media").delete()
            context.deleteDatabase(dbName)
        }
    }
}
