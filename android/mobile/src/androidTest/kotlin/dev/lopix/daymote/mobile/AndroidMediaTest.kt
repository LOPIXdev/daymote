package dev.lopix.daymote.mobile

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.provider.MediaStore
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import org.junit.Assert.*
import org.junit.Test

class AndroidMediaTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext

    @Test fun providerGrantsOnlyThePrivateOutputAndCameraBytesStayExact() {
        val root = File(app.filesDir, "instant-capture")
        val original = File(File(root, "photos").apply { mkdirs() }, UUID.randomUUID().toString())
        val authority = "${app.packageName}.capture-files"
        val provider = requireNotNull(app.packageManager.resolveContentProvider(authority, PackageManager.GET_META_DATA))
        assertFalse(provider.exported)
        assertTrue(provider.grantUriPermissions)
        val permissions = app.packageManager.getPackageInfo(app.packageName, PackageManager.GET_PERMISSIONS).requestedPermissions.orEmpty()
        assertFalse(Manifest.permission.CAMERA in permissions)
        assertFalse("android.permission.READ_MEDIA_IMAGES" in permissions)
        assertFalse(Manifest.permission.WRITE_EXTERNAL_STORAGE in permissions)
        assertThrows(IllegalArgumentException::class.java) { captureUri(app, File(root, "draft")) }
        assertThrows(IllegalArgumentException::class.java) { captureUri(app, File(root, "audio/private")) }
        assertThrows(IllegalArgumentException::class.java) { captureUri(app, File(root, "imports/picked")) }
        val videoOutput = captureUri(app, File(root, "videos/${UUID.randomUUID()}"))
        val videoIntent = CaptureVideoContract().createIntent(app, videoOutput)
        assertEquals(MediaStore.ACTION_VIDEO_CAPTURE, videoIntent.action)
        assertEquals(videoOutput, videoIntent.clipData!!.getItemAt(0).uri)
        assertEquals(CAMERA_GRANTS, videoIntent.flags and CAMERA_GRANTS)
        assertEquals(CaptureVideoContract.VIDEO_DURATION_HINT_SECONDS, videoIntent.getIntExtra(MediaStore.EXTRA_DURATION_LIMIT, 0))
        assertEquals(80L * 1024 * 1024, videoIntent.getLongExtra(MediaStore.EXTRA_SIZE_LIMIT, 0))
        assertFalse("android.permission.READ_MEDIA_VIDEO" in permissions)
        assertFalse("android.permission.READ_MEDIA_AUDIO" in permissions)
        assertFalse(Manifest.permission.READ_EXTERNAL_STORAGE in permissions)
        val uri = captureUri(app, original)
        val intent = CapturePhotoContract().createIntent(app, uri)
        assertEquals(MediaStore.ACTION_IMAGE_CAPTURE, intent.action)
        assertEquals(uri, intent.clipData!!.getItemAt(0).uri)
        assertEquals(CAMERA_GRANTS, intent.flags and CAMERA_GRANTS)
        val image = instrumentation.context.assets.open("photo.png").use { it.readBytes() }
        try {
            app.contentResolver.openOutputStream(uri, "w")!!.use { it.write(image) }
            assertEquals("image/png", validateAndroidMedia(CaptureMedium.PHOTO, original))
            assertArrayEquals(image, original.readBytes())
            app.contentResolver.openOutputStream(uri, "w")!!.use { it.write(image.copyOf(24)) }
            assertNull(validateAndroidMedia(CaptureMedium.PHOTO, original))
        } finally {
            app.revokeUriPermission(uri, CAMERA_GRANTS)
            original.delete()
        }
    }

    @Test fun platformValidationMatchesTheAllowlistAndTheRequestedMedium() {
        val original = File.createTempFile("synthetic-", ".bin", app.cacheDir)
        fun load(asset: String) = instrumentation.context.assets.open(asset).use { input -> original.outputStream().use(input::copyTo) }
        try {
            assertNull(validateAndroidMedia(CaptureMedium.AUDIO, original))
            load("tone.m4a")
            assertEquals("audio/mp4", validateAndroidMedia(CaptureMedium.AUDIO, original))
            assertNull("An audio-only MP4 is not a video", validateAndroidMedia(CaptureMedium.VIDEO, original))
            load("tone.wav")
            assertEquals("audio/wav", validateAndroidMedia(CaptureMedium.AUDIO, original))
            load("clip.mp4")
            assertEquals("video/mp4", validateAndroidMedia(CaptureMedium.VIDEO, original))
            assertNull("A file with a video track is not audio", validateAndroidMedia(CaptureMedium.AUDIO, original))
            assertNull(validateAndroidMedia(CaptureMedium.PHOTO, original))
            load("photo.png")
            assertNull(validateAndroidMedia(CaptureMedium.VIDEO, original))
            assertEquals("image/png", validateAndroidMedia(CaptureMedium.PHOTO, original))
            // Server photos are decoded from the bounded in-memory range read.
            assertNotNull(decodePreview(android.graphics.ImageDecoder.createSource(java.nio.ByteBuffer.wrap(original.readBytes()))))
            original.writeBytes(byteArrayOf(0, 0, 0, 24) + "ftypqt  ".toByteArray() + ByteArray(40))
            assertNull("QuickTime is outside the server allowlist", validateAndroidMedia(CaptureMedium.VIDEO, original))
        } finally {
            original.delete()
        }
    }

    @Test fun recorderProducesAacMp4FromTheEmulatorVirtualMicrophone() {
        assertEquals("Use the isolated emulator with host microphone disabled.",
            "1", instrumentation.uiAutomation.executeShellCommand("getprop ro.kernel.qemu").let { descriptor ->
                android.os.ParcelFileDescriptor.AutoCloseInputStream(descriptor).bufferedReader().use { it.readText().trim() }
            })
        val activity = instrumentation.startActivitySync(
            Intent(app, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
        val file = File.createTempFile("virtual-mic-", ".m4a", app.cacheDir)
        val device = AndroidOriginalRecorder(app)
        val failure = AtomicBoolean(false)
        try {
            instrumentation.waitForIdleSync()
            // The emulator's audio input can still be initializing right after a cold boot; retry the start briefly.
            var started: Throwable? = null
            for (attempt in 1..3) {
                started = null
                instrumentation.runOnMainSync {
                    started = runCatching { device.start(file, {}, { failure.set(true) }) }.exceptionOrNull()
                    if (started != null) device.release()
                }
                if (started == null) break
                Thread.sleep(2_000)
            }
            started?.let { throw it }
            Thread.sleep(1_000)
            instrumentation.runOnMainSync { device.stop() }
            assertFalse(failure.get())
            assertEquals("audio/mp4", validateAndroidMedia(CaptureMedium.AUDIO, file))
        } finally {
            instrumentation.runOnMainSync {
                device.release()
                activity.finish()
            }
            file.delete()
        }
    }
}
