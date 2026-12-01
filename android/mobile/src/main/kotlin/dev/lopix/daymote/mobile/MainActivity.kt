package dev.lopix.daymote.mobile

import android.Manifest
import android.content.pm.PackageManager
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import dev.lopix.daymote.nativecapture.NativeRuntime
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val runtime by lazy { NativeRuntime.get(applicationContext) }
    private val workspace by viewModels<MobileWorkspace> {
        viewModelFactory { initializer { MobileWorkspace(runtime.connections, runtime) } }
    }
    private val speech by lazy { AndroidSpeech(this, workspace) }
    private val preferences by lazy { getSharedPreferences("daymote_capture", MODE_PRIVATE) }
    private var speechLanguage by mutableStateOf(SpeechLanguage.SYSTEM)
    private var permissionRound: Long? = null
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
        val languageTag = preferences.getString(SPEECH_LANGUAGE, null)
        speechLanguage = SpeechLanguage.entries.firstOrNull { it.tag == languageTag } ?: SpeechLanguage.SYSTEM
        enableEdgeToEdge()
        setContent {
            DaymoteApp(workspace, ::startSpeech, speech::finish, ::cancelSpeech, speechLanguage,
                ::chooseSpeechLanguage, ::protectConnection)
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        permissionRound?.let { outState.putLong(PERMISSION_ROUND, it) }
    }

    override fun onStop() {
        speech.cancel()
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
        if (permissionRound != null) return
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
    }
}
