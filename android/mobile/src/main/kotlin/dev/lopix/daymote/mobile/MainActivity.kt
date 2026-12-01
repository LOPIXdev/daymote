package dev.lopix.daymote.mobile

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import dev.lopix.daymote.nativecapture.NativeRuntime
import java.io.File
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val runtime by lazy { NativeRuntime.get(applicationContext) }
    private val workspace by viewModels<MobileWorkspace> {
        viewModelFactory {
            initializer {
                val app = applicationContext
                MobileWorkspace(runtime.connections, runtime, mediaFactory = { scope ->
                    MediaCapture(MediaDraftStore(File(app.filesDir, "instant-capture")), runtime,
                        scope, Dispatchers.IO, ::validateAndroidMedia, { file ->
                            app.revokeUriPermission(captureUri(app, file), CAMERA_GRANTS)
                        })
                })
            }
        }
    }
    private val speech by lazy { AndroidSpeech(this, workspace) }
    private val preferences by lazy { getSharedPreferences("daymote_capture", MODE_PRIVATE) }
    private var speechLanguage by mutableStateOf(SpeechLanguage.SYSTEM)
    private var permissionRound: Long? = null
    private var cameraRound: UUID? = null
    private var pickerRound: UUID? = null
    private var audioPermissionRound: UUID? = null
    private val photo = registerForActivityResult(CapturePhotoContract()) { accepted -> cameraFinished(accepted) }
    private val video = registerForActivityResult(CaptureVideoContract()) { accepted -> cameraFinished(accepted) }
    // The system Photo Picker needs no storage permission; the library falls back to the document picker without it.
    private val visualPicker = registerForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> pickerFinished(uri) }
    private val audioPicker = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri -> pickerFinished(uri) }
    private val audioPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val id = audioPermissionRound
        audioPermissionRound = null
        if (id != null) workspace.media?.microphoneResult(id, granted, AndroidOriginalRecorder(applicationContext))
    }
    private val permission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val round = permissionRound
        permissionRound = null
        val attempt = workspace.voice?.takeIf { it.round == round } ?: return@registerForActivityResult
        if (granted) speech.start(attempt)
        else workspace.microphoneDenied(attempt.round)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        permissionRound = savedInstanceState?.getLong(PERMISSION_ROUND)?.takeIf { it != 0L }
        cameraRound = savedInstanceState?.getString(CAMERA_ROUND)?.let(UUID::fromString)
        pickerRound = savedInstanceState?.getString(PICKER_ROUND)?.let(UUID::fromString)
        audioPermissionRound = savedInstanceState?.getString("audio_round")?.let(UUID::fromString)
        val languageTag = preferences.getString(SPEECH_LANGUAGE, null)
        speechLanguage = SpeechLanguage.entries.firstOrNull { it.tag == languageTag } ?: SpeechLanguage.SYSTEM
        enableEdgeToEdge()
        setContent {
            DaymoteApp(workspace, ::startSpeech, speech::finish, ::cancelSpeech, speechLanguage,
                ::chooseSpeechLanguage, ::protectConnection, ::startMedia)
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        permissionRound?.let { outState.putLong(PERMISSION_ROUND, it) }
        cameraRound?.let { outState.putString(CAMERA_ROUND, it.toString()) }
        pickerRound?.let { outState.putString(PICKER_ROUND, it.toString()) }
        audioPermissionRound?.let { outState.putString("audio_round", it.toString()) }
    }

    override fun onStop() {
        speech.cancel()
        workspace.media?.interrupt()
        super.onStop()
    }

    override fun onStart() {
        super.onStart()
        lifecycleScope.launch { runtime.resume() }
        workspace.refreshJournalIfVisible()
    }

    private fun protectConnection(protect: Boolean) {
        if (protect) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }

    private fun startSpeech(useSystem: Boolean) {
        if (permissionRound != null || audioPermissionRound != null || workspace.media?.ownsMicrophone == true) return
        val engine = speech.selectEngine(useSystem)
        if (engine == null) {
            workspace.voiceUnavailable()
            return
        }
        val attempt = workspace.beginVoice(engine, speechLanguage) ?: return
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            speech.start(attempt)
        } else {
            permissionRound = attempt.round
            permission.launch(Manifest.permission.RECORD_AUDIO)
        }
    }

    private fun cameraFinished(accepted: Boolean) {
        val id = cameraRound
        cameraRound = null
        if (id != null) workspace.media?.cameraResult(id, accepted)
    }

    private fun pickerFinished(uri: Uri?) {
        val id = pickerRound
        pickerRound = null
        if (id != null) workspace.media?.importResult(id, uri?.let { pickedSource(applicationContext, it) })
    }

    private fun startMedia(medium: CaptureMedium, import: Boolean) {
        val media = workspace.media ?: return
        if (workspace.busy || workspace.voice != null || permissionRound != null || audioPermissionRound != null ||
            cameraRound != null || pickerRound != null) return
        val draft = media.prepare(medium, import) ?: return
        if (import) {
            pickerRound = draft.identity.id
            try {
                when (medium) {
                    CaptureMedium.PHOTO -> visualPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                    CaptureMedium.VIDEO -> visualPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.VideoOnly))
                    CaptureMedium.AUDIO -> audioPicker.launch(arrayOf("audio/*"))
                }
            } catch (_: ActivityNotFoundException) {
                pickerRound = null
                media.launchFailed("No file picker is available.")
            } catch (_: RuntimeException) {
                pickerRound = null
                media.launchFailed("Could not open the file picker.")
            }
        } else if (medium != CaptureMedium.AUDIO) {
            cameraRound = draft.identity.id
            try {
                val output = captureUri(this, requireNotNull(media.file))
                if (medium == CaptureMedium.PHOTO) photo.launch(output) else video.launch(output)
            } catch (_: ActivityNotFoundException) {
                cameraRound = null
                media.launchFailed("No camera app is available.")
            } catch (_: RuntimeException) {
                cameraRound = null
                media.launchFailed("Could not open the camera.")
            }
        } else if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            media.microphoneResult(draft.identity.id, true, AndroidOriginalRecorder(applicationContext))
        } else {
            audioPermissionRound = draft.identity.id
            try {
                audioPermission.launch(Manifest.permission.RECORD_AUDIO)
            } catch (_: RuntimeException) {
                audioPermissionRound = null
                media.launchFailed("Could not request microphone access.")
            }
        }
    }

    private fun cancelSpeech() {
        speech.cancel()
        workspace.voice?.let { workspace.voiceFailed(it.round, "Speech canceled. You can type or try again.") }
    }

    private fun chooseSpeechLanguage(language: SpeechLanguage) {
        speechLanguage = language
        preferences.edit().putString(SPEECH_LANGUAGE, language.tag).apply()
    }

    private companion object {
        const val SPEECH_LANGUAGE = "speech_language"
        const val PERMISSION_ROUND = "permission_round"
        const val CAMERA_ROUND = "camera_round"
        const val PICKER_ROUND = "picker_round"
    }
}
