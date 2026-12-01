package dev.lopix.daymote.nativecapture

import dev.lopix.daymote.core.CaptureApiException
import dev.lopix.daymote.core.CaptureCreate
import java.io.IOException
import java.net.ProtocolException

/** Returns true when WorkManager should retry with backoff. */
internal fun drainQueue(
    queue: QueueStore,
    scope: String,
    stillActive: () -> Boolean,
    verify: () -> Unit,
    create: (CaptureCreate) -> Unit,
): Boolean {
    val pending = queue.snapshot(scope).pending
    if (pending.any { it.failure == QueueFailure.AUTH }) return false
    val eligible = pending.filterNot(QueuedCapture::terminal)
    var verified = false
    for (item in eligible.take(20)) {
        if (!stillActive()) return false
        try {
            if (!verified) {
                verify()
                verified = true
                if (!stillActive()) return false
            }
            create(item.payload)
        } catch (error: IOException) {
            val classified = classify(error)
            val failure = if (!verified && classified.terminal) QueueFailure.UNCONFIRMED else classified
            queue.fail(scope, item.payload.id, failure)
            if (failure == QueueFailure.AUTH) return false
            if (!failure.terminal) return true
            continue
        }
        queue.acknowledge(scope, item.payload.id)
    }
    return eligible.size > 20
}

private fun classify(error: IOException): QueueFailure = when (error) {
    is CaptureApiException -> when (error.status) {
        401, 403 -> QueueFailure.AUTH
        409 -> if (error.detail == "capture_deleted") QueueFailure.DELETED else QueueFailure.CONFLICT
        408, 425, 429, in 500..599 -> QueueFailure.SERVER
        else -> QueueFailure.REJECTED
    }
    is ProtocolException -> QueueFailure.UNCONFIRMED
    else -> QueueFailure.NETWORK
}
