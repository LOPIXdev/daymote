package dev.lopix.daymote.nativecapture

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import dev.lopix.daymote.core.LocalMediaException
import dev.lopix.daymote.core.MemoryCreate
import dev.lopix.daymote.core.legacyCaptureToMemory
import java.io.File
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.Json

/** A pending row from an earlier client that could not be converted. It is retained verbatim and never sent. */
data class QuarantinedCapture(val id: String, val body: String)

/**
 * Version 3 adds isolated attachment jobs and acknowledgements. Version 1 capture bodies still convert
 * within the upgrade transaction, preserving scope, ID, failure state and unconvertible rows.
 */
internal class SqliteQueue(context: Context, name: String = "daymote_outbox.db") :
    SQLiteOpenHelper(context, name, null, VERSION), QueueStore, MediaQueueStore {
    val revision = MutableStateFlow(0L)
    private val mediaFiles = MediaFiles(File(context.noBackupFilesDir, "$name.media")) { directory ->
        try {
            val fd = Os.open(directory.path, OsConstants.O_RDONLY, 0)
            try { Os.fsync(fd) } finally { Os.close(fd) }
        } catch (error: ErrnoException) {
            throw LocalMediaException("Could not commit private media storage.", error)
        }
    }

    override fun onConfigure(db: SQLiteDatabase) {
        db.execSQL("PRAGMA synchronous = FULL")
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE pending (scope TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, " +
            "failure TEXT, PRIMARY KEY (scope, id))")
        db.execSQL("CREATE TABLE acknowledgement (scope TEXT PRIMARY KEY NOT NULL, id TEXT NOT NULL)")
        createQuarantine(db)
        createMediaTables(db)
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        check(oldVersion in 1..2 && newVersion == VERSION) { "Missing queue migration from $oldVersion to $newVersion." }
        createMediaTables(db)
        if (oldVersion == 2) return
        createQuarantine(db)
        val rows = db.rawQuery("SELECT rowid, scope, id, body, failure FROM pending ORDER BY rowid", null).use {
            buildList { while (it.moveToNext()) add(LegacyRow(it.getLong(0), it.getString(1), it.getString(2), it.getString(3), it.getString(4))) }
        }
        for (row in rows) {
            val converted = legacyCaptureToMemory(row.body)?.takeIf { it.id.toString() == row.id }
            if (converted != null) {
                db.update("pending", ContentValues().apply { put("body", Json.encodeToString(converted)) },
                    "rowid = ?", arrayOf(row.rowId.toString()))
            } else {
                db.insertOrThrow("quarantine", null, ContentValues().apply {
                    put("scope", row.scope)
                    put("id", row.id)
                    put("body", row.body)
                    put("failure", row.failure)
                })
                db.delete("pending", "rowid = ?", arrayOf(row.rowId.toString()))
            }
        }
    }

    override fun snapshot(scope: String) = readableDatabase.transaction { db ->
        val pending = db.rawQuery("SELECT body, failure FROM pending WHERE scope = ? ORDER BY rowid", arrayOf(scope)).use {
            buildList {
                while (it.moveToNext()) {
                    val failure = it.getString(1)?.let(QueueFailure::valueOf)
                    add(QueuedCapture(Json.decodeFromString<MemoryCreate>(it.getString(0)), failure))
                }
            }
        }
        val last = db.rawQuery("SELECT id FROM acknowledgement WHERE scope = ?", arrayOf(scope)).use {
            if (it.moveToFirst()) UUID.fromString(it.getString(0)) else null
        }
        QueueSnapshot(pending, last)
    }

    override fun enqueue(scope: String, capture: MemoryCreate) = write { db ->
        require(capture.assets.isEmpty()) { "Use the attachment outbox." }
        val id = capture.id.toString()
        val body = Json.encodeToString(capture)
        val inserted = db.insertWithOnConflict("pending", null, ContentValues().apply {
            put("scope", scope)
            put("id", id)
            put("body", body)
        }, SQLiteDatabase.CONFLICT_IGNORE)
        if (inserted == -1L) {
            db.rawQuery("SELECT body FROM pending WHERE scope = ? AND id = ?", arrayOf(scope, id)).use {
                check(it.moveToFirst() && it.getString(0) == body) { "Capture ID already has a different payload." }
            }
        }
    }

    override fun acknowledge(scope: String, id: UUID) = write { db ->
        if (db.delete("pending", MATCH, args(scope, id)) == 1) {
            val result = db.insertWithOnConflict("acknowledgement", null, ContentValues().apply {
                put("scope", scope)
                put("id", id.toString())
            }, SQLiteDatabase.CONFLICT_REPLACE)
            check(result != -1L) { "Could not persist acknowledgement." }
        }
    }

    override fun fail(scope: String, id: UUID, failure: QueueFailure) = write { db ->
        db.update("pending", ContentValues().apply { put("failure", failure.name) }, MATCH, args(scope, id))
    }

    override fun clearAuth(scope: String) = write { db ->
        db.update("pending", ContentValues().apply { putNull("failure") }, "scope = ? AND failure = ?",
            arrayOf(scope, QueueFailure.AUTH.name))
    }

    override fun discard(scope: String, ids: List<UUID>) = write { db ->
        ids.forEach { db.delete("pending", MATCH, args(scope, it)) }
    }

    @Synchronized
    fun reapMedia() {
        val referenced = readableDatabase.rawQuery("SELECT directory FROM media_jobs", null).use { cursor ->
            buildSet { while (cursor.moveToNext()) add(UUID.fromString(cursor.getString(0))) }
        }
        mediaFiles.reap(referenced)
    }

    @Synchronized
    fun enqueueMedia(scope: String, draft: MemoryCreate, inputs: List<MediaInput>, checkActive: () -> Unit) {
        reapMedia()
        val (count, bytes) = readableDatabase.rawQuery("SELECT count(*), coalesce(sum(bytes), 0) FROM media_jobs", null).use {
            check(it.moveToFirst())
            it.getInt(0) to it.getLong(1)
        }
        val existing = mediaJobs(scope).find { it.memory.id == draft.id }
        if ((count >= MediaFiles.QUEUE_JOBS || bytes >= MediaFiles.QUEUE_BYTES) && existing == null) {
            throw LocalMediaException("Local media queue is full. Retry sync or discard a saved item.")
        }
        val available = MediaFiles.QUEUE_BYTES - maxOf(bytes, mediaFiles.usedBytes())
        val (directory, memory) = mediaFiles.stage(draft, inputs, available, checkActive)
        if (existing != null) {
            mediaFiles.release(directory)
            if (existing.memory != memory) throw LocalMediaException("This capture ID already has a different draft.")
            return
        }
        // If the commit throws, reconciliation checks the database before releasing this directory.
        write { db ->
            db.insertOrThrow("media_jobs", null, ContentValues().apply {
                put("scope", scope)
                put("id", memory.id.toString())
                put("body", Json.encodeToString(memory))
                put("directory", directory.toString())
                put("bytes", memory.assets.sumOf { it.sizeBytes })
                put("state", MediaState.PENDING.name)
            })
        }
    }

    private fun jobs(db: SQLiteDatabase, scope: String): List<MediaJob> = db.rawQuery(
        "SELECT body, directory, state, uploaded, failed_asset, failure, auth_key, attempted " +
            "FROM media_jobs WHERE scope = ? ORDER BY rowid", arrayOf(scope),
    ).use { cursor ->
        buildList {
            while (cursor.moveToNext()) {
                val uploaded = cursor.getString(3).split(',').filter(String::isNotEmpty).mapTo(mutableSetOf(), UUID::fromString)
                add(MediaJob(scope, Json.decodeFromString(cursor.getString(0)), UUID.fromString(cursor.getString(1)),
                    MediaState.valueOf(cursor.getString(2)), uploaded, cursor.getString(4)?.let(UUID::fromString),
                    cursor.getString(5)?.let(MediaFailure::valueOf), cursor.getString(6), cursor.getLong(7)))
            }
        }
    }

    override fun mediaJobs(scope: String) = jobs(readableDatabase, scope)

    fun mediaSnapshot(scope: String, progress: ActiveProgress?): MediaSnapshot = readableDatabase.transaction { db ->
        val pending = jobs(db, scope).map { job ->
            job.progress(progress?.takeIf { it.scope == job.scope && it.memory == job.memory.id })
        }
        val last = db.rawQuery("SELECT body FROM media_acknowledgement WHERE scope = ?", arrayOf(scope)).use {
            if (!it.moveToFirst()) null else
                MediaJob(scope, Json.decodeFromString(it.getString(0)), UUID(0, 0), MediaState.SYNCED).progress()
        }
        MediaSnapshot(pending, last)
    }

    override fun updateMedia(job: MediaJob) = write { db ->
        check(db.update("media_jobs", ContentValues().apply {
            put("state", job.state.name)
            put("uploaded", job.uploaded.joinToString(","))
            put("failed_asset", job.failedAsset?.toString())
            put("failure", job.failure?.name)
            put("auth_key", job.authKey)
            put("attempted", job.attempted)
        }, MATCH, args(job.scope, job.memory.id)) == 1)
    }

    override fun savedFile(job: MediaJob, asset: UUID): File = mediaFiles.file(job.directory, asset)

    @Synchronized
    override fun acknowledgeMedia(job: MediaJob) {
        write { db ->
            check(db.delete("media_jobs", MATCH, args(job.scope, job.memory.id)) == 1)
            val stored = db.insertWithOnConflict("media_acknowledgement", null, ContentValues().apply {
                put("scope", job.scope)
                put("body", Json.encodeToString(job.memory))
            }, SQLiteDatabase.CONFLICT_REPLACE)
            check(stored != -1L) { "Could not persist media acknowledgement." }
        }
        mediaFiles.release(job.directory)
    }

    @Synchronized
    fun discardMedia(job: MediaJob) {
        write { db -> check(db.delete("media_jobs", MATCH, args(job.scope, job.memory.id)) == 1) }
        mediaFiles.release(job.directory)
    }

    /** Explicit recovery path for rows an earlier client wrote in an unrecognized shape. */
    fun quarantined(scope: String): List<QuarantinedCapture> = readableDatabase.transaction { db ->
        db.rawQuery("SELECT id, body FROM quarantine WHERE scope = ? ORDER BY rowid", arrayOf(scope)).use {
            buildList { while (it.moveToNext()) add(QuarantinedCapture(it.getString(0), it.getString(1))) }
        }
    }

    fun discardQuarantined(scope: String, ids: List<String>) = write { db ->
        ids.forEach { db.delete("quarantine", "scope = ? AND id = ?", arrayOf(scope, it)) }
    }

    private fun write(operation: (SQLiteDatabase) -> Unit) {
        writableDatabase.transaction(operation)
        revision.update { it + 1 }
    }

    private inline fun <T> SQLiteDatabase.transaction(operation: (SQLiteDatabase) -> T): T {
        beginTransactionNonExclusive()
        try {
            return operation(this).also { setTransactionSuccessful() }
        } finally {
            endTransaction()
        }
    }

    private fun args(scope: String, id: UUID) = arrayOf(scope, id.toString())

    private class LegacyRow(val rowId: Long, val scope: String, val id: String, val body: String, val failure: String?)

    private companion object {
        const val VERSION = 3
        const val MATCH = "scope = ? AND id = ?"

        fun createQuarantine(db: SQLiteDatabase) {
            db.execSQL("CREATE TABLE quarantine (scope TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, " +
                "failure TEXT, PRIMARY KEY (scope, id))")
        }

        fun createMediaTables(db: SQLiteDatabase) {
            db.execSQL("CREATE TABLE media_jobs (scope TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, " +
                "directory TEXT NOT NULL UNIQUE, bytes INTEGER NOT NULL, state TEXT NOT NULL, " +
                "uploaded TEXT NOT NULL DEFAULT '', failed_asset TEXT, failure TEXT, auth_key TEXT, " +
                "attempted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (scope, id))")
            db.execSQL("CREATE TABLE media_acknowledgement (scope TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL)")
        }
    }
}
