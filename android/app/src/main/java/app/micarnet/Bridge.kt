package app.micarnet

import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Bundle
import android.provider.CalendarContract
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors

/** What the page can ask of the phone (`app/lib/native.js`). Only the app's own page is ever shown, so only it can ask. */
class Bridge(private val app: MainActivity, private val web: WebView) {
    /** Asking the speech service for its voices can take long, and the page asks often, so they are looked up beforehand. */
    @Volatile private var known: List<Voice> = emptyList()
    private val aside = Executors.newSingleThreadExecutor()
    private val tts: TextToSpeech = TextToSpeech(app) { if (it == TextToSpeech.SUCCESS) lookForVoices() }.apply {
        setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(id: String) = Unit
            override fun onDone(id: String) = answer(id, true)
            override fun onStop(id: String, interrupted: Boolean) = answer(id, true)
            @Deprecated("still the only one to override") override fun onError(id: String) = answer(id, false)
        })
    }

    /** Tells the page what came of something it asked for with this number. */
    fun answer(id: String, yes: Boolean) { web.post { web.evaluateJavascript("window.micarnetAnswer&&micarnetAnswer($id,$yes)", null) } }
    fun close() { aside.shutdownNow(); tts.shutdown() }

    /** The Spanish voices on this phone that work without a connection. Looked up again when the app comes back, as one may have been installed. */
    fun lookForVoices() {
        if (!aside.isShutdown) aside.execute {
            known = try {
                tts.voices.orEmpty().filter { it.locale.language == "es" && !it.isNetworkConnectionRequired && TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features.orEmpty() }
            } catch (e: Exception) {
                Log.w(TAG, "the voices could not be looked up", e)
                emptyList()
            }
        }
    }

    @JavascriptInterface fun version(): String = BuildConfig.VERSION_NAME
    @JavascriptInterface fun theme(name: String) = app.runOnUiThread { app.choose(name) }

    /** True once it is safely stored. */
    @JavascriptInterface fun share(text: String): Boolean = try {
        Store.of(app).take(text)
        true
    } catch (e: Exception) {
        Log.e(TAG, "the study figures could not be kept", e)
        false
    }
    @JavascriptInterface fun shared(): String = Store.of(app).counts()

    @JavascriptInterface fun voices(): String {
        val out = JSONArray()
        for (v in known) {
            out.put(JSONObject().put("voiceURI", v.name).put("name", v.name).put("lang", v.locale.toLanguageTag()).put("localService", true))
        }
        return out.toString()
    }
    @JavascriptInterface fun speak(id: Int, text: String, voice: String, rate: Double) {
        known.firstOrNull { it.name == voice }?.let { tts.voice = it }
        tts.setSpeechRate(rate.toFloat())
        if (tts.speak(text, TextToSpeech.QUEUE_FLUSH, Bundle(), id.toString()) != TextToSpeech.SUCCESS) answer(id.toString(), false)
    }
    @JavascriptInterface fun hush() { tts.stop() }

    /** Android asks where to put the file. */
    @JavascriptInterface fun save(id: Int, name: String, text: String) = app.runOnUiThread { app.save(name, text) { answer(id.toString(), it) } }

    /** Opens the calendar with a daily event filled in; the person saves it there. */
    @JavascriptInterface fun remind(title: String, start: Double): Boolean = try {
        app.startActivity(Intent(Intent.ACTION_INSERT, CalendarContract.Events.CONTENT_URI)
            .putExtra(CalendarContract.Events.TITLE, title).putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, start.toLong())
            .putExtra(CalendarContract.EXTRA_EVENT_END_TIME, start.toLong() + 600_000).putExtra(CalendarContract.Events.RRULE, "FREQ=DAILY")
            .putExtra(CalendarContract.Events.HAS_ALARM, true))
        true
    } catch (e: ActivityNotFoundException) {
        false
    }
}
