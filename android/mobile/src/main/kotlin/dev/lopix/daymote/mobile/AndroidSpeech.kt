package dev.lopix.daymote.mobile

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

internal class AndroidSpeech(private val context: Context, private val workspace: MobileWorkspace) {
    private var active: VoiceAttempt? = null
    private var recognizer: SpeechRecognizer? = null

    fun selectEngine(useSystem: Boolean): SpeechEngine? = when {
        !useSystem && SpeechRecognizer.isOnDeviceRecognitionAvailable(context) -> SpeechEngine.ON_DEVICE
        SpeechRecognizer.isRecognitionAvailable(context) -> SpeechEngine.SYSTEM
        else -> null
    }

    fun start(attempt: VoiceAttempt) {
        if (active != null) return
        active = attempt
        val round = attempt.round
        try {
            val session = when (attempt.engine) {
                SpeechEngine.ON_DEVICE -> SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
                SpeechEngine.SYSTEM -> SpeechRecognizer.createSpeechRecognizer(context)
            }
            recognizer = session
            session.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {
                    if (recognizer === session) workspace.voicePhase(round, VoicePhase.LISTENING)
                }

                override fun onPartialResults(partialResults: Bundle?) {
                    if (recognizer === session) partialResults.transcript()?.let { workspace.voicePartial(round, it) }
                }

                override fun onEndOfSpeech() {
                    if (recognizer === session) workspace.voicePhase(round, VoicePhase.TRANSCRIBING)
                }

                override fun onResults(results: Bundle?) {
                    if (recognizer !== session) return
                    release(cancel = false)
                    workspace.voiceResult(round, results.transcript())
                }

                override fun onError(error: Int) {
                    if (recognizer !== session) return
                    when (error) {
                        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> fail("Microphone access is needed to speak. You can type instead.")
                        SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT ->
                            fail("No speech was recognized. Try again or type.", true)
                        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE ->
                            fail("The recognizer couldn't use this language. Choose another language or type.", true)
                        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT ->
                            fail("Speech recognition needs a connection. You can type instead.", true)
                        else -> fail("Speech recognition stopped. Try again or type.", true)
                    }
                }

                override fun onBeginningOfSpeech() = Unit
                override fun onRmsChanged(rmsdB: Float) = Unit
                override fun onBufferReceived(buffer: ByteArray?) = Unit
                override fun onEvent(eventType: Int, params: Bundle?) = Unit
            })
            val request = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            attempt.language.tag?.let { request.putExtra(RecognizerIntent.EXTRA_LANGUAGE, it) }
            workspace.voicePhase(round, VoicePhase.STARTING)
            session.startListening(request)
        } catch (_: SecurityException) {
            fail("Microphone access is needed to speak. You can type instead.")
        } catch (_: RuntimeException) {
            fail("Could not start speech recognition. You can type instead.", true)
        }
    }

    fun finish() {
        val attempt = active ?: return
        try {
            workspace.voicePhase(attempt.round, VoicePhase.TRANSCRIBING)
            recognizer?.stopListening()
        } catch (_: RuntimeException) {
            fail("Could not finish speech recognition. Try again or type.")
        }
    }

    fun cancel() {
        val attempt = active ?: return
        release(cancel = true)
        workspace.voiceFailed(attempt.round, "Speech canceled. You can type or try again.")
    }

    private fun fail(message: String, canTrySystem: Boolean = false) {
        val attempt = active ?: return
        release(cancel = true)
        workspace.voiceFailed(attempt.round, message, canTrySystem)
    }

    private fun release(cancel: Boolean) {
        val session = recognizer
        recognizer = null
        active = null
        if (cancel) session?.cancel()
        session?.destroy()
    }

    private fun Bundle?.transcript(): String? = this?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
        ?.firstOrNull { it.isNotBlank() }
}
