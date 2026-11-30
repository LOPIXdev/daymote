package dev.lopix.daymote.nativecapture

import dev.lopix.daymote.core.CaptureCreate
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update

class FakeOutbox : Outbox {
    private val scopes = mutableMapOf<DeviceConnection, MutableStateFlow<QueueSnapshot>>()
    var enqueueError: Exception? = null

    override fun observe(connection: DeviceConnection) = scopes.getOrPut(connection) { MutableStateFlow(QueueSnapshot()) }

    override suspend fun enqueue(connection: DeviceConnection, capture: CaptureCreate) {
        enqueueError?.let { throw it }
        observe(connection).update { it.copy(pending = it.pending + QueuedCapture(capture)) }
    }

    override suspend fun retry(connection: DeviceConnection) = Unit

    override suspend fun discard(connection: DeviceConnection, ids: List<UUID>) {
        observe(connection).update { it.copy(pending = it.pending.filterNot { row -> row.payload.id in ids }) }
    }

    fun publish(connection: DeviceConnection, snapshot: QueueSnapshot) {
        observe(connection).value = snapshot
    }
}
