package dev.lopix.daymote.nativecapture

import dev.lopix.daymote.core.CaptureApi
import dev.lopix.daymote.core.CaptureApiException
import dev.lopix.daymote.core.LocalMediaException
import dev.lopix.daymote.core.MediaCancellation
import dev.lopix.daymote.core.MediaKind
import dev.lopix.daymote.core.MemoryCreate
import java.io.File
import java.io.IOException
import java.net.ProtocolException
import java.util.UUID
import kotlinx.coroutines.flow.Flow

/** The caller supplies a stable asset UUID and an openable source. It can release the source after enqueue returns. */
data class MediaInput(
    val id: UUID,
    val kind: MediaKind,
    val filename: String,
    val mimeType: String,
    val open: () -> java.io.InputStream,
)

enum class MediaState { PENDING, UPLOADING, UPLOADED, RETRYABLE, BLOCKED, AUTH_PAUSED, CANCELLED, SYNCED }
enum class MediaFailure { ACCESS, INTERRUPTED, SERVER, UNCONFIRMED, LOCAL_ORIGINAL, REJECTED }

data class MediaAssetProgress(val id: UUID, val state: MediaState, val totalBytes: Long, val sentBytes: Long?)
data class MediaProgress(
    val id: UUID,
    val capturedAt: java.time.Instant,
    val state: MediaState,
    val assets: List<MediaAssetProgress>,
    val failure: MediaFailure? = null,
)
data class MediaSnapshot(val jobs: List<MediaProgress>, val lastSynced: MediaProgress? = null)

interface MediaOutbox {
    fun observeMedia(connection: DeviceConnection): Flow<MediaSnapshot>
    suspend fun enqueueMedia(connection: DeviceConnection, draft: MemoryCreate, inputs: List<MediaInput>)
    suspend fun retryMedia(connection: DeviceConnection, id: UUID)
    suspend fun cancelMedia(connection: DeviceConnection, id: UUID)
    suspend fun discardMedia(connection: DeviceConnection, id: UUID)
}

internal data class MediaJob(
    val scope: String,
    val memory: MemoryCreate,
    val directory: UUID,
    val state: MediaState = MediaState.PENDING,
    val uploaded: Set<UUID> = emptySet(),
    val failedAsset: UUID? = null,
    val failure: MediaFailure? = null,
    val authKey: String? = null,
    val attempted: Long = 0,
) {
    fun progress(active: ActiveProgress? = null): MediaProgress {
        val displayed = if (state == MediaState.UPLOADING && active == null) MediaState.PENDING else state
        return MediaProgress(memory.id, memory.capturedAt, displayed, memory.assets.map { asset ->
            val assetState = when {
                displayed == MediaState.SYNCED -> MediaState.SYNCED
                asset.id in uploaded -> MediaState.UPLOADED
                asset.id == active?.asset -> MediaState.UPLOADING
                failedAsset == asset.id || (failedAsset == null && displayed in STOPPED_STATES) -> displayed
                else -> MediaState.PENDING
            }
            val sent = when (assetState) {
                MediaState.UPLOADED, MediaState.SYNCED -> asset.sizeBytes
                MediaState.UPLOADING -> active?.sent
                else -> 0L
            }
            MediaAssetProgress(asset.id, assetState, asset.sizeBytes, sent)
        }, failure)
    }
}

private val STOPPED_STATES = setOf(MediaState.RETRYABLE, MediaState.BLOCKED, MediaState.AUTH_PAUSED, MediaState.CANCELLED)
internal data class ActiveProgress(val scope: String, val memory: UUID, val asset: UUID? = null, val sent: Long? = null)

internal interface MediaQueueStore {
    fun mediaJobs(scope: String): List<MediaJob>
    fun updateMedia(job: MediaJob)
    fun savedFile(job: MediaJob, asset: UUID): File
    fun acknowledgeMedia(job: MediaJob)
}

internal enum class MediaDrain { DONE, CONTINUE, RETRY }

internal fun drainMedia(
    queue: MediaQueueStore,
    scope: String,
    authKey: String,
    api: CaptureApi,
    cancellation: MediaCancellation,
    stillActive: () -> Boolean,
    select: (MediaJob) -> Boolean,
    progress: (ActiveProgress) -> Unit,
): MediaDrain {
    val jobs = queue.mediaJobs(scope)
    if (jobs.any { it.state == MediaState.AUTH_PAUSED && it.authKey == authKey }) return MediaDrain.DONE
    val eligible = jobs.filterNot { it.state == MediaState.BLOCKED || it.state == MediaState.CANCELLED }
    var job = eligible.minWithOrNull(compareBy<MediaJob>({ it.state == MediaState.RETRYABLE }, { it.attempted }))
        ?: return MediaDrain.DONE
    val more = if (eligible.size > 1) MediaDrain.CONTINUE else MediaDrain.DONE
    if (!select(job)) return more
    val fresh = eligible.any { it != job && it.state != MediaState.RETRYABLE }
    fun check() {
        cancellation.check()
        if (!stillActive()) throw IOException("The connection changed.")
    }

    var failedAsset: UUID? = null
    var verified = false
    val attempted = System.currentTimeMillis()
    try {
        check()
        api.verifyEnrollment(cancellation)
        verified = true
        check()
        val declared = api.declareMedia(job.memory, cancellation)
        check()
        job = job.copy(state = MediaState.UPLOADING, uploaded = if (declared.readyReaderRecord) job.uploaded else declared.uploaded, failedAsset = null,
            failure = null, authKey = null, attempted = attempted)
        queue.updateMedia(job)
        if (!declared.readyReaderRecord) {
            for (asset in job.memory.assets) {
                if (asset.id in job.uploaded) continue
                failedAsset = asset.id
                check()
                progress(ActiveProgress(scope, job.memory.id, asset.id))
                var lastTick = System.nanoTime()
                api.uploadMedia(job.memory.id, asset, queue.savedFile(job, asset.id), cancellation) { bytes ->
                    val now = System.nanoTime()
                    if (bytes == asset.sizeBytes || now - lastTick >= 100_000_000L) {
                        progress(ActiveProgress(scope, job.memory.id, asset.id, bytes))
                        lastTick = now
                    }
                }
                check()
                job = job.copy(uploaded = job.uploaded + asset.id)
                queue.updateMedia(job)
                progress(ActiveProgress(scope, job.memory.id))
            }
        }
        failedAsset = null
        check()
        api.finalizeMedia(job.memory, cancellation)
        check()
        queue.acknowledgeMedia(job)
    } catch (error: IOException) {
        if (!stillActive()) return MediaDrain.DONE
        if (runCatching(cancellation::check).isFailure) return more
        var (state, failure) = classifyMedia(error)
        if (!verified && state == MediaState.BLOCKED) {
            state = MediaState.RETRYABLE
            failure = MediaFailure.UNCONFIRMED
        }
        queue.updateMedia(job.copy(state = state, failure = failure, failedAsset = failedAsset,
            authKey = authKey.takeIf { state == MediaState.AUTH_PAUSED }, attempted = attempted))
        return when (state) {
            MediaState.AUTH_PAUSED -> MediaDrain.DONE
            MediaState.RETRYABLE -> if (fresh) MediaDrain.CONTINUE else MediaDrain.RETRY
            else -> more
        }
    }
    return more
}

private fun classifyMedia(error: IOException): Pair<MediaState, MediaFailure> = when (error) {
    is CaptureApiException -> when {
        error.status in setOf(401, 403) -> MediaState.AUTH_PAUSED to MediaFailure.ACCESS
        error.status in setOf(408, 425, 429) || error.status in 500..599 ||
            (error.status == 409 && error.detail in setOf("upload_in_progress", "upload_superseded", "media_incomplete")) ->
            MediaState.RETRYABLE to MediaFailure.SERVER
        else -> MediaState.BLOCKED to MediaFailure.REJECTED
    }
    is ProtocolException -> MediaState.RETRYABLE to MediaFailure.UNCONFIRMED
    is LocalMediaException -> MediaState.BLOCKED to MediaFailure.LOCAL_ORIGINAL
    else -> MediaState.RETRYABLE to MediaFailure.INTERRUPTED
}
