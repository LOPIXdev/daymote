package dev.lopix.daymote.nativecapture

import dev.lopix.daymote.core.MemoryCreate
import java.util.UUID
import kotlinx.coroutines.flow.Flow

enum class QueueFailure(val message: String, val terminal: Boolean = false) {
    AUTH("Access denied. Update the device token in Connection, then retry sync."),
    NETWORK("Could not reach the API. Sync will retry."),
    SERVER("The server is temporarily unavailable. Sync will retry."),
    UNCONFIRMED("Could not verify the server response. Sync will retry."),
    CONFLICT("The server already has a different entry with this ID. Copy the text, then discard this copy.", true),
    DELETED("This entry was deleted on the server.", true),
    REJECTED("The server rejected this entry. Review the text before making a new capture.", true),
}

data class QueuedCapture(val payload: MemoryCreate, val failure: QueueFailure? = null) {
    val error: String? get() = failure?.message
    val terminal: Boolean get() = failure?.terminal == true
}

data class QueueSnapshot(val pending: List<QueuedCapture> = emptyList(), val lastSynced: UUID? = null)

interface Outbox {
    fun observe(connection: DeviceConnection): Flow<QueueSnapshot>
    suspend fun enqueue(connection: DeviceConnection, capture: MemoryCreate)
    suspend fun retry(connection: DeviceConnection)
    suspend fun discard(connection: DeviceConnection, ids: List<UUID>)
}

internal interface QueueStore {
    fun snapshot(scope: String): QueueSnapshot
    fun enqueue(scope: String, capture: MemoryCreate)
    fun acknowledge(scope: String, id: UUID)
    fun fail(scope: String, id: UUID, failure: QueueFailure)
    fun clearAuth(scope: String)
    fun discard(scope: String, ids: List<UUID>)
}
