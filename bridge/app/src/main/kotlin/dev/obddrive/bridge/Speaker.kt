package dev.obddrive.bridge

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale

/**
 * Speaks alert text as navigation guidance: requests "transient, may duck" audio focus so music from other apps
 * drops in volume while the alert plays, then releases it so the music comes back. The web app cannot do this itself.
 */
class Speaker(private val context: Context, private val onState: (String) -> Unit) {
    private val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val attrs = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
        .setAudioAttributes(attrs).setWillPauseWhenDucked(false).build()
    private var ready = false
    private val pending = ArrayDeque<String>()
    private var counter = 0

    private val tts: TextToSpeech = TextToSpeech(context) { status ->
        ready = status == TextToSpeech.SUCCESS
        if (ready) {
            val lang = if (tts.isLanguageAvailable(Locale("en", "IN")) >= TextToSpeech.LANG_AVAILABLE) Locale("en", "IN") else Locale.UK
            tts.language = lang
            tts.setAudioAttributes(attrs)
            tts.setSpeechRate(1.05f)
            tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(id: String?) {}
                override fun onDone(id: String?) = release()
                @Deprecated("Deprecated in Java") override fun onError(id: String?) = release()
                override fun onError(id: String?, code: Int) = release()
            })
            onState("Voice ready (${lang.toLanguageTag()})")
            while (pending.isNotEmpty()) speak(pending.removeFirst())
        } else onState("Voice unavailable: no text-to-speech engine")
    }

    fun speak(text: String) {
        if (!ready) { pending.addLast(text); return }
        audio.requestAudioFocus(focus)
        val params = Bundle().apply { putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_MUSIC) }
        tts.speak(text, TextToSpeech.QUEUE_FLUSH, params, "alert-${counter++}")
    }

    private fun release() { if (!tts.isSpeaking) audio.abandonAudioFocusRequest(focus) }

    fun shutdown() { release(); tts.stop(); tts.shutdown() }
}
