package dev.lopix.daymote.core

import java.io.IOException
import java.net.ProtocolException
import java.time.DateTimeException
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody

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
    IOException("Capture API returned HTTP $status.")

/** Blocking client. Call from a worker thread and retain the original payload across retries. */
class CaptureApi(private val config: CaptureApiConfig) {
    private val http = OkHttpClient.Builder()
        .followRedirects(false)
        .followSslRedirects(false)
        .retryOnConnectionFailure(false)
        .callTimeout(15, TimeUnit.SECONDS)
        .build()
    private val captures = config.base.newBuilder().encodedPath("/api/v1/captures").build()

    fun verifyEnrollment() {
        val url = config.base.newBuilder().encodedPath("/api/v1/auth/device").build()
        val enrollment = decode<Enrollment>(request(url, "GET", setOf(200)))
        if (enrollment.ownerId != config.ownerId || enrollment.role != config.role.wireName) {
            throw CaptureApiException(403, "insufficient_scope")
        }
    }

    fun create(capture: CaptureCreate): CaptureAcknowledgement {
        val content = request(captures, "POST", setOf(200, 201), encode(capture))
        val ack = if (config.role == DeviceRole.CAPTURE) {
            decode<CaptureAcknowledgement>(content)
        } else {
            val record = decode<CaptureRecord>(content)
            if (record.rawText != capture.rawText || record.source != capture.source || record.inputType != capture.inputType) {
                throw ProtocolException("Capture response did not acknowledge the original payload.")
            }
            CaptureAcknowledgement(record.id, record.capturedAt, record.receivedAt)
        }
        if (ack.id != capture.id || ack.capturedAt != capture.capturedAt) {
            throw ProtocolException("Capture response did not acknowledge the original payload.")
        }
        return ack
    }

    fun list(): List<CaptureRecord> = decode(request(captures, "GET", setOf(200)))

    fun edit(id: UUID, text: String): CaptureRecord {
        val url = captures.newBuilder().addPathSegment(id.toString()).build()
        return decode(request(url, "PATCH", setOf(200), encode(CaptureEdit(text))))
    }

    private fun request(
        url: HttpUrl,
        method: String,
        expected: Set<Int>,
        body: RequestBody? = null,
    ): String {
        val request = Request.Builder().url(url).method(method, body)
            .header("Authorization", "Bearer ${config.deviceToken}")
            .header("Accept", "application/json")
            .header("Cache-Control", "no-store")
            .build()
        http.newCall(request).execute().use { response ->
            val content = response.body?.string().orEmpty()
            if (response.code !in expected) {
                val error = runCatching { json.decodeFromString<ApiErrorBody>(content) }.getOrNull()
                throw CaptureApiException(response.code, error?.detail?.takeIf { it in safeErrorDetails })
            }
            return content
        }
    }

    private inline fun <reified T> encode(value: T): RequestBody =
        json.encodeToString(value).toRequestBody(jsonMediaType)

    private inline fun <reified T> decode(value: String): T = try {
        json.decodeFromString(value)
    } catch (_: IllegalArgumentException) {
        throw ProtocolException("Capture API returned invalid JSON data.")
    } catch (_: DateTimeException) {
        throw ProtocolException("Capture API returned an invalid timestamp.")
    }

    @Serializable
    private data class CaptureEdit(val text: String)

    @Serializable
    private data class Enrollment(@SerialName("owner_id") val ownerId: String, val role: String)

    @Serializable
    private data class ApiErrorBody(val detail: String)

    private companion object {
        val json = Json { ignoreUnknownKeys = true }
        val jsonMediaType = "application/json".toMediaType()
        val safeErrorDetails = setOf(
            "unauthorized", "insufficient_scope", "capture_not_found", "capture_id_conflict", "capture_deleted",
        )
    }
}
