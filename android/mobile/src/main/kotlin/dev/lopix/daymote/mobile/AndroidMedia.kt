package dev.lopix.daymote.mobile

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaRecorder
import android.net.Uri
import android.provider.MediaStore
import android.provider.OpenableColumns
import dev.lopix.daymote.core.MediaKind
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import java.io.File
import java.io.IOException

internal class CaptureFileProvider : FileProvider()

internal fun captureUri(context: Context, file: File): Uri =
    FileProvider.getUriForFile(context, "${context.packageName}.capture-files", file)

internal const val CAMERA_GRANTS = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION

internal class CapturePhotoContract : ActivityResultContracts.TakePicture() {
    override fun createIntent(context: Context, input: Uri): Intent =
        super.createIntent(context, input).apply {
            clipData = ClipData.newRawUri("Daymote photo output", input)
            addFlags(CAMERA_GRANTS)
        }
}

/**
 * System video capture into one app-owned output URI. Duration and size are hints the camera app may ignore, so the
 * captured file is checked against the actual byte limit before review.
 */
internal class CaptureVideoContract : ActivityResultContracts.CaptureVideo() {
    override fun createIntent(context: Context, input: Uri): Intent =
        super.createIntent(context, input).apply {
            clipData = ClipData.newRawUri("Daymote video output", input)
            addFlags(CAMERA_GRANTS)
            putExtra(MediaStore.EXTRA_DURATION_LIMIT, VIDEO_DURATION_HINT_SECONDS)
            putExtra(MediaStore.EXTRA_SIZE_LIMIT, MediaKind.VIDEO.maxBytes)
        }

    companion object { const val VIDEO_DURATION_HINT_SECONDS = 60 }
}

/** Opens a picked URI once for a bounded copy. The provider's size is a hint; its display name is never used. */
internal fun pickedSource(context: Context, uri: Uri): MediaSource {
    val declared = runCatching {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst() && !cursor.isNull(0)) cursor.getLong(0).takeIf { it >= 0 } else null
        }
    }.getOrNull()
    return MediaSource(declared) {
        context.contentResolver.openInputStream(uri) ?: throw IOException("The selected file is unavailable.")
    }
}

internal class AndroidOriginalRecorder(private val context: Context) : OriginalRecorder {
    private var active: MediaRecorder? = null

    override fun start(file: File, limit: () -> Unit, failure: () -> Unit) {
        val recorder = MediaRecorder(context)
        active = recorder
        recorder.setAudioSource(MediaRecorder.AudioSource.MIC)
        recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
        recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
        recorder.setAudioChannels(1)
        recorder.setAudioSamplingRate(44_100)
        recorder.setAudioEncodingBitRate(96_000)
        recorder.setMaxDuration(MAX_AUDIO_SECONDS * 1_000)
        recorder.setMaxFileSize(20L * 1024 * 1024)
        recorder.setOutputFile(file.absolutePath)
        recorder.setOnInfoListener { source, code, _ ->
            if (source === active && code in setOf(MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED,
                    MediaRecorder.MEDIA_RECORDER_INFO_MAX_FILESIZE_REACHED)) limit()
        }
        recorder.setOnErrorListener { source, _, _ -> if (source === active) failure() }
        recorder.prepare()
        recorder.start()
    }

    override fun stop() { active?.stop() }

    override fun release() {
        val recorder = active
        active = null
        runCatching { recorder?.release() }
    }

    companion object { const val MAX_AUDIO_SECONDS = 300 }
}

internal fun previewPhoto(file: File): Pair<String, Bitmap>? {
    var mime = ""
    return try {
        val bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
            mime = info.mimeType
            val longest = maxOf(info.size.width, info.size.height)
            decoder.setTargetSampleSize(((longest.toLong() + 959) / 960).toInt().coerceAtLeast(1))
            decoder.setOnPartialImageListener { false }
        }
        mime to bitmap
    } catch (_: IOException) {
        null
    }
}

/**
 * Returns the server MIME type for a valid original, or null. The container signature must match the server's
 * allowlist for this medium, then the platform must decode a photo or find a readable track of the right type.
 * Codec playability on other devices is not proven (DQA-008).
 */
internal fun validateAndroidMedia(medium: CaptureMedium, file: File): String? {
    val candidates = signatureTypes(readPrefix(file, 64)) intersect medium.kind.mimeTypes
    if (candidates.isEmpty()) return null
    return when (medium) {
        CaptureMedium.PHOTO -> previewPhoto(file)?.let { (mime, bitmap) -> bitmap.recycle(); mime.takeIf { it in candidates } }
        CaptureMedium.VIDEO -> candidates.singleOrNull { it.startsWith("video/") }?.takeIf { hasTracks(file, video = true) }
        CaptureMedium.AUDIO -> candidates.singleOrNull()?.takeIf { hasTracks(file, video = false) }
    }
}

/** A video needs a readable video track; audio needs a readable audio track and no video track. */
private fun hasTracks(file: File, video: Boolean): Boolean {
    val extractor = MediaExtractor()
    try {
        extractor.setDataSource(file.absolutePath)
        val types = (0 until extractor.trackCount).map { extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME).orEmpty() }
        val wanted = types.indexOfFirst { it.startsWith(if (video) "video/" else "audio/") }
        if (wanted < 0 || (!video && types.any { it.startsWith("video/") })) return false
        extractor.selectTrack(wanted)
        return extractor.sampleSize > 0
    } catch (_: IOException) {
        return false
    } finally {
        extractor.release()
    }
}
