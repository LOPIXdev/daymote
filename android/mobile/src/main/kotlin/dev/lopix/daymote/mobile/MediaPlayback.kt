package dev.lopix.daymote.mobile

import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.media.MediaDataSource
import android.media.MediaPlayer
import android.util.Log
import android.view.SurfaceHolder
import android.view.SurfaceView
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.TextButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import java.io.File
import java.nio.ByteBuffer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Exposes a [RangeReader] to MediaPlayer; the player reads on its own thread and closes the source on release. */
internal class RemoteMediaDataSource(private val reader: RangeReader) : MediaDataSource() {
    override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int) = reader.readAt(position, buffer, offset, size)
    override fun getSize() = reader.size
    override fun close() = reader.close()
}

/** Where a playable original comes from: the private review copy on this phone or the authorized server copy. */
internal sealed interface PlaybackSource {
    data class Local(val file: File) : PlaybackSource
    class Remote(val key: Any, val reader: () -> RangeReader?) : PlaybackSource
}

/**
 * Explicit Play/Stop for audio or video. Nothing plays automatically, and the player and its surface are released when
 * playback stops, the composable leaves, or the app stops. Unsupported codecs produce a readable error.
 */
@Composable
internal fun MediaPlayback(source: PlaybackSource, video: Boolean, noun: String) {
    val key: Any = when (source) {
        is PlaybackSource.Local -> source.file
        is PlaybackSource.Remote -> source.key
    }
    var player by remember(key) { mutableStateOf<MediaPlayer?>(null) }
    var failed by remember(key) { mutableStateOf(false) }
    var playing by remember(key) { mutableStateOf(false) }
    var width by remember(key) { mutableIntStateOf(0) }
    var height by remember(key) { mutableIntStateOf(0) }
    var holder by remember(key) { mutableStateOf<SurfaceHolder?>(null) }
    fun stop() {
        player?.release()
        player = null
        playing = false
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(key, lifecycle) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_STOP) stop() }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer); stop() }
    }
    fun play() {
        val next = MediaPlayer()
        player = next
        failed = false
        try {
            when (source) {
                is PlaybackSource.Local -> next.setDataSource(source.file.absolutePath)
                is PlaybackSource.Remote -> next.setDataSource(RemoteMediaDataSource(requireNotNull(source.reader())))
            }
            if (video) holder?.let(next::setDisplay)
            next.setOnVideoSizeChangedListener { _, w, h -> if (player === next) { width = w; height = h } }
            next.setOnPreparedListener {
                if (player === next) {
                    debugLog("Playback prepared: $noun, ${next.duration} ms")
                    if (runCatching { next.start() }.isFailure) { stop(); failed = true } else {
                        playing = true
                        debugLog("Playback started: $noun")
                    }
                }
            }
            next.setOnCompletionListener {
                if (player === next) {
                    debugLog("Playback completed: $noun at ${next.currentPosition} ms")
                    stop()
                }
            }
            next.setOnErrorListener { _, what, extra ->
                if (player === next) {
                    debugLog("Playback error: $noun what=$what extra=$extra")
                    stop()
                    failed = true
                }
                true
            }
            next.prepareAsync()
        } catch (_: Exception) {
            stop()
            failed = true
        }
    }
    if (video && player != null) {
        val ratio = if (width > 0 && height > 0) width.toFloat() / height else 16f / 9f
        AndroidView(
            factory = { context ->
                SurfaceView(context).apply {
                    this.holder.addCallback(object : SurfaceHolder.Callback {
                        override fun surfaceCreated(created: SurfaceHolder) {
                            holder = created
                            player?.setDisplay(created)
                        }
                        override fun surfaceChanged(changed: SurfaceHolder, format: Int, w: Int, h: Int) = Unit
                        override fun surfaceDestroyed(destroyed: SurfaceHolder) {
                            holder = null
                            runCatching { player?.setDisplay(null) }
                        }
                    })
                }
            },
            // The height cap must precede aspectRatio, which otherwise fixes the size and ignores the cap.
            modifier = Modifier.fillMaxWidth().heightIn(max = 360.dp).aspectRatio(ratio)
                .semantics { contentDescription = "Video playback" },
        )
    }
    TextButton(onClick = { if (player != null) stop() else play() }) {
        Text(if (player == null) "Play $noun" else if (playing) "Stop playback" else "Stop loading")
    }
    if (failed) StatusText("Could not play this $noun on this phone. The original is unchanged.", error = true)
}

/** Debug builds only; messages carry media kinds, sizes, durations and error codes, never URLs, tokens or content. */
private fun debugLog(message: String) {
    if (BuildConfig.DEBUG) Log.w("DaymoteMedia", message)
}

/** Decodes a bounded image with a target size, so a full-resolution original never becomes a full-size bitmap. */
internal fun decodePreview(source: ImageDecoder.Source): Bitmap? = try {
    ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
        val longest = maxOf(info.size.width, info.size.height)
        decoder.setTargetSampleSize(((longest.toLong() + 959) / 960).toInt().coerceAtLeast(1))
        decoder.setOnPartialImageListener { false }
    }
} catch (error: Exception) {
    debugLog("ImageDecoder rejected the photo: ${error.javaClass.simpleName}")
    null
}

/** A server photo loaded with [load] (an authorized, size-bounded read) and decoded off the main thread. */
@Composable
internal fun RemoteImage(key: Any, description: String, load: suspend () -> ByteArray?) {
    var bitmap by remember(key) { mutableStateOf<Bitmap?>(null) }
    var failed by remember(key) { mutableStateOf(false) }
    var attempt by remember(key) { mutableIntStateOf(0) }
    LaunchedEffect(key, attempt) {
        failed = false
        val decoded = try {
            val bytes = load()
            if (bytes == null) null else withContext(Dispatchers.IO) {
                decodePreview(ImageDecoder.createSource(ByteBuffer.wrap(bytes))).also {
                    if (it == null) debugLog("Photo decode failed for ${bytes.size} bytes")
                }
            }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            debugLog("Photo read failed: ${error.javaClass.simpleName} ${error.message.orEmpty()}")
            null
        }
        bitmap = decoded
        failed = decoded == null
    }
    bitmap?.let { Image(it.asImageBitmap(), description, Modifier.fillMaxWidth().heightIn(max = 360.dp)) }
    if (bitmap == null && !failed) StatusText("Loading photo…")
    if (failed) {
        StatusText("Could not show this photo on this phone.", error = true)
        TextButton(onClick = { attempt++ }) { Text("Retry photo") }
    }
}
