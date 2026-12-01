package dev.lopix.daymote.wear

import android.app.Activity
import android.app.RemoteInput
import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Bundle
import android.speech.RecognizerIntent
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import androidx.wear.input.RemoteInputIntentHelper
import dev.lopix.daymote.core.CaptureMethod
import dev.lopix.daymote.nativecapture.NativeRuntime
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val runtime by lazy { NativeRuntime.get(applicationContext) }
    private val workspace by viewModels<WatchWorkspace> {
        viewModelFactory { initializer { WatchWorkspace(runtime.connections, runtime) } }
    }

    private val speech = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        workspace.speechResult(result.resultCode, result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS))
    }

    private val keyboard = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        workspace.keyboardResult(result.resultCode, result.data?.let {
            RemoteInput.getResultsFromIntent(it)?.getCharSequence(THOUGHT)?.toString()
        })
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { WatchApp(workspace, ::speak, ::type, ::protectConnection) }
    }

    override fun onStart() {
        super.onStart()
        lifecycleScope.launch { runtime.resume() }
    }

    private fun speak() {
        if (!workspace.delegateInput(CaptureMethod.DICTATION)) return
        val request = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, resources.configuration.locales[0].toLanguageTag())
        try {
            speech.launch(request)
        } catch (_: ActivityNotFoundException) {
            workspace.speechLaunchFailed(permissionDenied = false)
        } catch (_: SecurityException) {
            workspace.speechLaunchFailed(permissionDenied = true)
        }
    }

    private fun type() {
        if (!workspace.delegateInput(CaptureMethod.TEXT)) return
        val request = RemoteInputIntentHelper.createActionRemoteInputIntent()
        val field = RemoteInput.Builder(THOUGHT).setLabel("Type a thought").setAllowFreeFormInput(true).build()
        RemoteInputIntentHelper.putRemoteInputsExtra(request, listOf(field))
        try {
            keyboard.launch(request)
        } catch (_: ActivityNotFoundException) {
            workspace.keyboardResult(Activity.RESULT_FIRST_USER)
        } catch (_: SecurityException) {
            workspace.keyboardResult(Activity.RESULT_FIRST_USER)
        }
    }

    private fun protectConnection(protect: Boolean) {
        if (protect) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }

    private companion object { const val THOUGHT = "daymote_thought" }
}
