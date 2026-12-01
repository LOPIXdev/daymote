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

internal fun validateAndroidMedia(medium: CaptureMedium, file: File): String? = when (medium) {
    CaptureMedium.PHOTO -> previewPhoto(file)?.let { (mime, bitmap) -> bitmap.recycle(); mime }
    CaptureMedium.AUDIO -> validateAudio(file)
}

private fun validateAudio(file: File): String? {
    if (!hasIsoFileType(file)) return null
    val extractor = MediaExtractor()
    try {
        extractor.setDataSource(file.absolutePath)
        if (extractor.trackCount != 1) return null
        val track = extractor.getTrackFormat(0)
        if (track.getString(MediaFormat.KEY_MIME) != MediaFormat.MIMETYPE_AUDIO_AAC) return null
        extractor.selectTrack(0)
        return if (extractor.sampleSize > 0) "audio/mp4" else null
    } catch (_: IOException) {
        return null
    } finally {
        extractor.release()
    }
}
