package dev.lopix.daymote.nativecapture

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import dev.lopix.daymote.core.CaptureCreate
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.Json

internal class SqliteQueue(context: Context, name: String = "daymote_outbox.db") :
    SQLiteOpenHelper(context, name, null, 1), QueueStore {
    val revision = MutableStateFlow(0L)

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE pending (scope TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, " +
            "failure TEXT, PRIMARY KEY (scope, id))")
        db.execSQL("CREATE TABLE acknowledgement (scope TEXT PRIMARY KEY NOT NULL, id TEXT NOT NULL)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        error("Missing queue migration from $oldVersion to $newVersion.")
    }

    override fun snapshot(scope: String) = readableDatabase.transaction { db ->
        val pending = db.rawQuery("SELECT body, failure FROM pending WHERE scope = ? ORDER BY rowid", arrayOf(scope)).use {
            buildList {
                while (it.moveToNext()) {
                    val failure = it.getString(1)?.let(QueueFailure::valueOf)
                    add(QueuedCapture(Json.decodeFromString<CaptureCreate>(it.getString(0)), failure))
                }
            }
        }
        val last = db.rawQuery("SELECT id FROM acknowledgement WHERE scope = ?", arrayOf(scope)).use {
            if (it.moveToFirst()) UUID.fromString(it.getString(0)) else null
        }
        QueueSnapshot(pending, last)
    }

    override fun enqueue(scope: String, capture: CaptureCreate) = write { db ->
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

    private companion object { const val MATCH = "scope = ? AND id = ?" }
}
