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

    @Test fun extractorAcceptsAacOriginalAndRejectsEmptyOrWrongContainer() {
        val original = File.createTempFile("synthetic-", ".m4a", app.cacheDir)
        try {
            assertNull(validateAndroidMedia(CaptureMedium.AUDIO, original))
            instrumentation.context.assets.open("tone.wav").use { input -> original.outputStream().use(input::copyTo) }
            assertNull(validateAndroidMedia(CaptureMedium.AUDIO, original))
            instrumentation.context.assets.open("tone.m4a").use { input -> original.outputStream().use(input::copyTo) }
            assertEquals("audio/mp4", validateAndroidMedia(CaptureMedium.AUDIO, original))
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
            instrumentation.runOnMainSync { device.start(file, {}, { failure.set(true) }) }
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
