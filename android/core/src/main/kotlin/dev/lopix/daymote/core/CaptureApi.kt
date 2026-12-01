@file:UseSerializers(UuidSerializer::class)

package dev.lopix.daymote.core

import java.io.File
import java.io.IOException
import java.net.ProtocolException
import java.time.DateTimeException
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.UseSerializers
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okio.BufferedSink

enum class DeviceRole(val wireName: String) {
    CAPTURE("capture"),
    PHONE("phone"),
}

class CaptureApiConfig(
    baseUrl: String,
    internal val deviceToken: String,
    allowDebugHttp: Boolean = false,
) {
    internal val base = requireNotNull(baseUrl.toHttpUrlOrNull()) { "Invalid API base URL." }
    val canonicalBaseUrl: String get() = base.toString().removeSuffix("/")
    private val enrollment = requireNotNull(deviceTokenPattern.matchEntire(deviceToken)) {
        "Enter a device token issued by the Daymote administrator."
    }
    val ownerId: String = enrollment.groupValues[1]
    val role: DeviceRole = DeviceRole.entries.first { it.wireName == enrollment.groupValues[2] }

    init {
        require(base.encodedPath.removeSuffix("/") == "/api/v1" &&
            base.username.isEmpty() && base.password.isEmpty() &&
            base.query == null && base.fragment == null
        ) { "Use an API base URL ending in /api/v1." }
        require(base.isHttps || (allowDebugHttp && isDebugHost(base.host))) {
            "The capture API requires HTTPS. Debug HTTP requires a private IPv4 or loopback address."
        }
    }

    private fun isDebugHost(host: String): Boolean {
        if (host == "localhost" || host == "::1") return true
        val address = host.split('.').mapNotNull(String::toIntOrNull)
        if (address.size != 4 || address.any { it !in 0..255 } || address.joinToString(".") != host) {
            return false
        }
        return address[0] in listOf(10, 127) ||
            (address[0] == 172 && address[1] in 16..31) ||
            (address[0] == 192 && address[1] == 168)
    }

    private companion object {
        val deviceTokenPattern = Regex("dm1\\.([a-f0-9]{32})\\.(capture|phone)\\.[a-f0-9]{32}\\.[A-Za-z0-9_-]{43}")
    }
}

class CaptureApiException(val status: Int, val detail: String?) :
    IOException("Daymote API returned HTTP $status.")

data class JournalDay(val zone: ZoneId, val items: List<MemoryRecord>)

/**
 * Blocking client for the canonical Memory API. Call from a worker thread and retain the original payload across
 * retries. Every successful create is checked against the exact submitted identity and originals.
 */
class CaptureApi(private val config: CaptureApiConfig) {
    private val http = OkHttpClient.Builder()
        .followRedirects(false)
        .followSslRedirects(false)
        .retryOnConnectionFailure(false)
        .callTimeout(15, TimeUnit.SECONDS)
        .build()
    private val memories = config.base.newBuilder().encodedPath("/api/v1/memories").build()
    private val mediaHttp by lazy {
        http.newBuilder().writeTimeout(45, TimeUnit.SECONDS).readTimeout(45, TimeUnit.SECONDS).build()
    }

    fun verifyEnrollment(cancellation: MediaCancellation? = null) {
        val url = config.base.newBuilder().encodedPath("/api/v1/auth/device").build()
        val enrollment = decode<Enrollment>(request(url, "GET", setOf(200), cancellation = cancellation))
        if (enrollment.ownerId != config.ownerId || enrollment.role != config.role.wireName) {
            throw CaptureApiException(403, "insufficient_scope")
        }
    }

    fun create(memory: MemoryCreate): CaptureReceipt {
        require(memory.assets.isEmpty()) { "Use the attachment transfer API." }
        val content = request(memories, "POST", setOf(200, 201), encode(memory))
        val receipt = if (config.role == DeviceRole.CAPTURE) {
            decode<CaptureReceipt>(content)
        } else {
            val record = decode<MemoryRecord>(content)
            if (!record.acknowledges(memory)) throw ProtocolException("Memory response did not acknowledge the original payload.")
            CaptureReceipt(record.id, record.capturedAt, record.receivedAt)
        }
        if (receipt.id != memory.id || receipt.capturedAt != memory.capturedAt) {
            throw ProtocolException("Memory response did not acknowledge the original payload.")
        }
        return receipt
    }

    fun declareMedia(memory: MemoryCreate, cancellation: MediaCancellation): MediaDeclaration {
        require(memory.assets.isNotEmpty() && memory.initialReview == null)
        val content = request(memories, "POST", setOf(200, 201), encode(memory), cancellation)
        // Ready phone replays contain the full record without digests. Only finalize can confirm those bytes.
        if (config.role == DeviceRole.PHONE && "capture_method" in decode<JsonObject>(content)) {
            val record = decode<MemoryRecord>(content)
            val assets = decode<ReaderMediaDeclaration>(content).assets
            if (!record.acknowledges(memory) || assets.size != memory.assets.size || !memory.assets.all { asset ->
                assets.singleOrNull { it.id == asset.id } == ReaderMediaAsset(
                    asset.id, asset.kind, asset.displayFilename, asset.mimeType, asset.sizeBytes, "ready",
                )
            }) throw ProtocolException("Invalid ready declaration acknowledgement.")
            return MediaDeclaration(emptySet(), readyReaderRecord = true)
        }
        val receipt = decode<MediaReceipt>(content)
        if (!receipt.matches(memory, ready = false)) throw ProtocolException("Invalid declaration acknowledgement.")
        return MediaDeclaration(receipt.assets.filter { it.state == "ready" }.mapTo(mutableSetOf()) { it.id })
    }

    fun uploadMedia(
        memoryId: UUID,
        asset: MediaAsset,
        file: File,
        cancellation: MediaCancellation,
        progress: (Long) -> Unit = {},
    ) {
        if (!file.isFile || file.length() != asset.sizeBytes) throw LocalMediaException("The saved attachment is unavailable or changed.")
        val url = memoryUrl(memoryId).newBuilder().addPathSegment("assets")
            .addPathSegment(asset.id.toString()).addPathSegment("content").build()
        val body = object : RequestBody() {
            override fun contentType() = asset.mimeType.toMediaType()
            override fun contentLength() = asset.sizeBytes
            override fun isOneShot() = true
            override fun writeTo(sink: BufferedSink) {
                val input = try { file.inputStream() } catch (error: IOException) {
                    throw LocalMediaException("Could not open the saved attachment.", error)
                }
                input.use {
                    val buffer = ByteArray(64 * 1024)
                    var sent = 0L
                    while (true) {
                        cancellation.check()
                        val read = try { it.read(buffer) } catch (error: IOException) {
                            throw LocalMediaException("Could not read the saved attachment.", error)
                        }
                        if (read == -1) break
                        if (sent + read > asset.sizeBytes) throw LocalMediaException("The saved attachment size changed.")
                        sink.write(buffer, 0, read)
                        sent += read
                        progress(sent)
                    }
                    if (sent != asset.sizeBytes) throw LocalMediaException("The saved attachment size changed.")
                }
            }
        }
        val receipt = decode<UploadReceipt>(request(url, "PUT", setOf(200, 201), body, cancellation, asset.kind.timeoutSeconds))
        if (receipt.memoryId != memoryId || receipt.assetId != asset.id || receipt.state != "ready" ||
            receipt.sizeBytes != asset.sizeBytes || receipt.sha256 != asset.sha256 || receipt.memoryState !in setOf("ready", "pending")
        ) throw ProtocolException("Invalid upload acknowledgement.")
    }

    fun finalizeMedia(memory: MemoryCreate, cancellation: MediaCancellation) {
        val url = memoryUrl(memory.id).newBuilder().addPathSegment("finalize").build()
        val receipt = decode<MediaReceipt>(request(url, "POST", setOf(200), byteArrayOf().toRequestBody(), cancellation, timeoutSeconds = 60))
        if (!receipt.matches(memory, ready = true)) throw ProtocolException("Invalid finalization acknowledgement.")
    }

    /** Reads every page of one journal day in ascending capture order. */
    /** Deletes a memory with the delete grant. The server tombstones the ID and removes its originals; a repeat returns 204. */
    fun delete(id: UUID) {
        request(memoryUrl(id), "DELETE", setOf(204))
    }

    /**
     * Reads one byte range of a ready original with the media-read grant. Redirects are refused, so the bearer value
     * never reaches another location, and nothing is cached. The reply must be `206` for exactly the requested range of
     * an original with the record's size and MIME type, and the body is read with that bound.
     */
    fun readMediaRange(
        memoryId: UUID,
        asset: ReaderMediaAsset,
        offset: Long,
        length: Int,
        cancellation: MediaCancellation? = null,
    ): ByteArray {
        require(asset.sizeBytes > 0 && offset in 0 until asset.sizeBytes && length in 1..MAX_RANGE_BYTES)
        val end = minOf(asset.sizeBytes, offset + length) - 1
        val expected = (end - offset + 1).toInt()
        val url = memoryUrl(memoryId).newBuilder().addPathSegment("assets")
            .addPathSegment(asset.id.toString()).addPathSegment("content").build()
        val request = Request.Builder().url(url).get()
            .header("Authorization", "Bearer ${config.deviceToken}")
            .header("Range", "bytes=$offset-$end")
            .header("Cache-Control", "no-store")
            .build()
        // A range GET is idempotent. One retry covers a pooled connection the network closed while idle; HTTP and
        // protocol errors are never retried.
        return try {
            readRange(request, asset, offset, end, expected, cancellation)
        } catch (error: IOException) {
            if (error is CaptureApiException || error is ProtocolException || runCatching { cancellation?.check() }.isFailure) throw error
            readRange(request, asset, offset, end, expected, cancellation)
        }
    }

    private fun readRange(
        request: Request,
        asset: ReaderMediaAsset,
        offset: Long,
        end: Long,
        expected: Int,
        cancellation: MediaCancellation?,
    ): ByteArray {
        val call = mediaHttp.newCall(request)
        call.timeout().timeout(asset.kind.timeoutSeconds, TimeUnit.SECONDS)
        cancellation?.attach(call)
        try {
            call.execute().use { response ->
                val body = response.body ?: throw ProtocolException("Missing media response.")
                if (response.code != 206) {
                    val content = if (body.source().request(256L * 1024 + 1)) "" else body.string()
                    val error = runCatching { json.decodeFromString<ApiErrorBody>(content) }.getOrNull()
                    throw CaptureApiException(response.code, error?.detail?.takeIf { it in safeErrorDetails })
                }
                if (response.header("Content-Range") != "bytes $offset-$end/${asset.sizeBytes}" ||
                    response.header("Content-Type")?.substringBefore(';')?.trim() != asset.mimeType
                ) throw ProtocolException("Unexpected media range response.")
                val source = body.source()
                if (source.request(expected + 1L)) throw ProtocolException("Oversized media range response.")
                if (!source.request(expected.toLong())) throw ProtocolException("Incomplete media range response.")
                return source.readByteArray(expected.toLong())
            }
        } finally {
            cancellation?.detach(call)
        }
    }

    /** Reads a whole original that fits [maxBytes] in one bounded range request, for example a photo to display. */
    fun readMedia(memoryId: UUID, asset: ReaderMediaAsset, maxBytes: Int, cancellation: MediaCancellation? = null): ByteArray {
        if (asset.sizeBytes !in 1..minOf(maxBytes, MAX_RANGE_BYTES).toLong()) throw ProtocolException("The original exceeds the display limit.")
        return readMediaRange(memoryId, asset, 0, asset.sizeBytes.toInt(), cancellation)
    }

    fun listDay(day: LocalDate): List<MemoryRecord> = readJournalDay(day).items

    fun readJournalDay(day: LocalDate): JournalDay {
        val items = mutableListOf<MemoryRecord>()
        var cursor: String? = null
        var zone: ZoneId? = null
        repeat(MAX_DAY_PAGES) {
            val url = memories.newBuilder().addQueryParameter("day", day.toString()).addQueryParameter("limit", "100")
                .apply { cursor?.let { addQueryParameter("cursor", it) } }.build()
            val page = decode<MemoryPage>(request(url, "GET", setOf(200)))
            val pageZone = try {
                ZoneId.of(page.journalZone)
            } catch (_: DateTimeException) {
                throw ProtocolException("Journal page returned an invalid timezone.")
            }
            if (page.fromDay != day.toString() || page.toDay != day.toString() || (zone != null && zone != pageZone)) {
                throw ProtocolException("Journal page did not match the requested day.")
            }
            zone = pageZone
            items += page.items
            cursor = page.nextCursor ?: return JournalDay(pageZone, items)
        }
        throw ProtocolException("Journal day exceeded the client page limit.")
    }

    fun get(id: UUID): MemoryRecord = decode(request(memoryUrl(id), "GET", setOf(200)))

    fun getRevision(memoryId: UUID, revisionId: UUID): RevisionRecord =
        decode(request(memoryUrl(memoryId).newBuilder().addPathSegment("revisions").addPathSegment(revisionId.toString()).build(), "GET", setOf(200)))

    /**
     * Writes a manual display snapshot at the record's version and carries its current note forward. After a lost or
     * unverifiable reply, the revision is read back by its own ID before the failure is reported.
     */
    fun revise(record: MemoryRecord, revisionId: UUID, text: String): MemoryRecord {
        val note = record.currentNote
        val url = memoryUrl(record.id).newBuilder().addPathSegment("revisions").build()
        fun verify(revision: RevisionRecord): RevisionRecord {
            if (revision.id != revisionId || revision.kind != "manual" || revision.provenance != "owner_manual" ||
                revision.text != text || revision.note != note || revision.sourceRevisionId != record.currentRevision?.id ||
                revision.inputVersion != record.version || revision.resultVersion != record.version + 1
            ) throw ProtocolException("Revision response did not acknowledge the submitted snapshot.")
            return revision
        }
        val revision = try {
            verify(decode<RevisionRecord>(request(url, "POST", setOf(201), encode(RevisionWrite(revisionId, record.version, text, note)))))
        } catch (error: IOException) {
            val maybeCommitted = error !is CaptureApiException || error.status >= 500 || error.status == 408 ||
                (error.status == 409 && error.detail == "revision_conflict")
            if (!maybeCommitted) throw error
            val saved = try {
                getRevision(record.id, revisionId)
            } catch (readError: IOException) {
                if (readError is CaptureApiException && readError.status in listOf(401, 403)) throw readError
                throw error
            }
            verify(saved)
        }
        return record.copy(version = revision.resultVersion, currentRevision = revision)
    }

    private fun memoryUrl(id: UUID) = memories.newBuilder().addPathSegment(id.toString()).build()

    private fun request(
        url: HttpUrl,
        method: String,
        expected: Set<Int>,
        body: RequestBody? = null,
        cancellation: MediaCancellation? = null,
        timeoutSeconds: Long? = null,
    ): String {
        val request = Request.Builder().url(url).method(method, body)
            .header("Authorization", "Bearer ${config.deviceToken}")
            .header("Accept", "application/json")
            .header("Cache-Control", "no-store")
            .build()
        val call = (if (timeoutSeconds == null) http else mediaHttp).newCall(request)
        if (timeoutSeconds != null) call.timeout().timeout(timeoutSeconds, TimeUnit.SECONDS)
        cancellation?.attach(call)
        try {
            call.execute().use { response ->
                val responseBody = response.body
                val oversized = cancellation != null && responseBody?.source()?.request(256L * 1024 + 1) == true
                val content = if (oversized) "" else responseBody?.string().orEmpty()
                if (response.code !in expected) {
                    val error = runCatching { json.decodeFromString<ApiErrorBody>(content) }.getOrNull()
                    throw CaptureApiException(response.code, error?.detail?.takeIf { it in safeErrorDetails })
                }
                if (oversized) throw ProtocolException("Oversized media response.")
                return content
            }
        } finally {
            cancellation?.detach(call)
        }
    }

    private inline fun <reified T> encode(value: T): RequestBody =
        json.encodeToString(value).toRequestBody(jsonMediaType)

    private inline fun <reified T> decode(value: String): T = try {
        json.decodeFromString(value)
    } catch (_: IllegalArgumentException) {
        throw ProtocolException("Daymote API returned invalid JSON data.")
    } catch (_: DateTimeException) {
        throw ProtocolException("Daymote API returned an invalid timestamp.")
    }

    @Serializable
    private data class RevisionWrite(
        val id: UUID,
        @SerialName("expected_version") val expectedVersion: Long,
        val text: String,
        val note: String? = null,
    )

    @Serializable
    private data class Enrollment(@SerialName("owner_id") val ownerId: String, val role: String)

    @Serializable
    private data class ApiErrorBody(val detail: String)

    private companion object {
        const val MAX_DAY_PAGES = 20
        const val MAX_RANGE_BYTES = 16 * 1024 * 1024
        val json = Json { ignoreUnknownKeys = true }
        val jsonMediaType = "application/json".toMediaType()
        val safeErrorDetails = setOf(
            "unauthorized", "insufficient_scope", "memory_not_found", "revision_not_found", "memory_id_conflict",
            "memory_deleted", "revision_conflict", "invalid_request", "invalid_cursor", "media_upload_unavailable",
            "request_too_large", "unsupported_media_type",
            "upload_not_authorized", "upload_in_progress", "upload_superseded", "media_incomplete",
            "asset_not_found", "original_unavailable",
        )
    }
}
