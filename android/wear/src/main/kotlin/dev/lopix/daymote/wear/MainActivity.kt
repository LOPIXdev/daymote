package dev.lopix.daymote.wear

import android.app.Activity
import android.app.RemoteInput
import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Bundle
import android.speech.RecognizerIntent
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
        when (result.resultCode) {
            Activity.RESULT_OK -> workspace.receiveInput(CaptureMethod.DICTATION, result.data
                ?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull { it.isNotBlank() })
            Activity.RESULT_CANCELED -> workspace.endInput(CaptureMethod.DICTATION, "Speech canceled.")
            RecognizerIntent.RESULT_NO_MATCH -> workspace.endInput(CaptureMethod.DICTATION, "No speech recognized. Try again or type.", true)
            RecognizerIntent.RESULT_NETWORK_ERROR -> workspace.endInput(CaptureMethod.DICTATION, "Speech needs a connection. You can type instead.", true)
            else -> workspace.endInput(CaptureMethod.DICTATION, "Speech unavailable. Try again or type.", true)
        }
    }

    private val keyboard = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        when (result.resultCode) {
            Activity.RESULT_OK -> workspace.receiveInput(CaptureMethod.TEXT, result.data?.let {
                RemoteInput.getResultsFromIntent(it)?.getCharSequence(THOUGHT)?.toString()
            })
            Activity.RESULT_CANCELED -> workspace.endInput(CaptureMethod.TEXT, "Text entry canceled.")
            else -> workspace.useInlineText()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { WatchApp(workspace, ::speak, ::type) }
    }

    override fun onStart() {
        super.onStart()
        lifecycleScope.launch { runtime.resume() }
    }

    private fun speak() {
        if (!workspace.startInput(CaptureMethod.DICTATION)) return
        val request = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, resources.configuration.locales[0].toLanguageTag())
        try {
            speech.launch(request)
        } catch (_: ActivityNotFoundException) {
            workspace.endInput(CaptureMethod.DICTATION, "Speech unavailable. You can type instead.", true)
        } catch (_: SecurityException) {
            workspace.endInput(CaptureMethod.DICTATION, "Could not open speech. You can type instead.", true)
        }
    }

    private fun type() {
        if (!workspace.startInput(CaptureMethod.TEXT)) return
        val request = RemoteInputIntentHelper.createActionRemoteInputIntent()
        val field = RemoteInput.Builder(THOUGHT).setLabel("Type a thought").setAllowFreeFormInput(true).build()
        RemoteInputIntentHelper.putRemoteInputsExtra(request, listOf(field))
        try {
            keyboard.launch(request)
        } catch (_: ActivityNotFoundException) {
            workspace.useInlineText()
        } catch (_: SecurityException) {
            workspace.useInlineText()
        }
    }

    private companion object { const val THOUGHT = "daymote_thought" }
}
