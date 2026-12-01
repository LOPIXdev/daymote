package dev.lopix.daymote.nativecapture

import dev.lopix.daymote.core.MemoryCreate
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update

class FakeOutbox : Outbox {
    private val scopes = mutableMapOf<String, MutableStateFlow<QueueSnapshot>>()
    var enqueueError: Exception? = null
    var lastRetriedScope: String? = null
        private set

    override fun observe(connection: DeviceConnection) = scopes.getOrPut(connection.scope) { MutableStateFlow(QueueSnapshot()) }

    override suspend fun enqueue(connection: DeviceConnection, capture: MemoryCreate) {
        enqueueError?.let { throw it }
        observe(connection).update { it.copy(pending = it.pending + QueuedCapture(capture)) }
    }

    override suspend fun retry(connection: DeviceConnection) {
        lastRetriedScope = connection.scope
    }

    override suspend fun discard(connection: DeviceConnection, ids: List<UUID>) {
        observe(connection).update { it.copy(pending = it.pending.filterNot { row -> row.payload.id in ids }) }
    }

    fun publish(connection: DeviceConnection, snapshot: QueueSnapshot) {
        observe(connection).value = snapshot
    }
}
