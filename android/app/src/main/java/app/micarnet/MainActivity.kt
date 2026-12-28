package app.micarnet

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.webkit.ConsoleMessage
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import java.io.IOException

const val TAG = "MiCarnet"

/**
 * An address Google keeps out of use on the internet for exactly this. The page's files are answered from inside the
 * app, and its storage belongs to this address in this app only. Changing it would leave everybody's progress behind.
 */
private const val HOST = WebViewAssetLoader.DEFAULT_DOMAIN
private const val HOME = "https://$HOST/carnet/index.html"

/** When the page was closed by the system, to tell once from again and again. */
private val crashes = mutableListOf<Long>()

/** Mi Carnet itself: the same pages as on the web, carried inside the app. */
class MainActivity : ComponentActivity() {
    private lateinit var root: FrameLayout
    private lateinit var foot: View
    private lateinit var web: WebView
    private lateinit var bridge: Bridge

    private var chosen: ValueCallback<Array<Uri>>? = null
    private val open = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        // Left unanswered, the page could never open a file again.
        chosen?.onReceiveValue(uri?.let { arrayOf(it) })
        chosen = null
    }
    private var saving: Pair<String, (Boolean) -> Unit>? = null
    private val create = registerForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        val (text, done) = saving ?: return@registerForActivityResult
        saving = null
        done(uri != null && try {
            contentResolver.openOutputStream(uri, "wt")!!.use { it.write(text.toByteArray()) }
            true
        } catch (e: Exception) {
            Log.w(TAG, "the backup could not be written", e)
            false
        })
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.isNavigationBarContrastEnforced = false
        root = FrameLayout(this)
        foot = View(this)
        root.addView(foot, FrameLayout.LayoutParams(MATCH_PARENT, 0, Gravity.BOTTOM))
        setContentView(root)
        // The page keeps clear of the status bar, the navigation bar, a camera hole and the keyboard.
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, all ->
            val bars = all.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val keys = all.getInsets(WindowInsetsCompat.Type.ime())
            web.layoutParams = FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT).apply { setMargins(bars.left, bars.top, bars.right, maxOf(bars.bottom, keys.bottom)) }
            foot.layoutParams = FrameLayout.LayoutParams(MATCH_PARENT, bars.bottom, Gravity.BOTTOM)
            WindowInsetsCompat.CONSUMED
        }
        openPage()
        paint()
        // What is on top closes first, then a session is paused, then the start page (`micarnetBack` in app/main.js).
        // After that the app steps back without losing its place.
        onBackPressedDispatcher.addCallback(this) {
            web.evaluateJavascript("!!(window.micarnetBack&&micarnetBack())") { if (it != "true") moveTaskToBack(true) }
        }
    }

    override fun onStart() {
        super.onStart()
        bridge.lookForVoices()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        paint()
    }

    override fun onDestroy() {
        bridge.close()
        root.removeView(web)
        web.destroy()
        super.onDestroy()
    }

    private val look by lazy { getSharedPreferences("look", Context.MODE_PRIVATE) }
    fun choose(theme: String) {
        if (look.getString("theme", "auto") != theme) look.edit().putString("theme", theme).apply()
        paint()
    }

    /** The strips behind the phone's own bars take the colours of the page beside them. */
    private fun paint() {
        val dark = when (look.getString("theme", "auto")) {
            "dark" -> true
            "light" -> false
            else -> resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
        }
        val page = Color.parseColor(if (dark) "#11151D" else "#F6F7FB")
        root.setBackgroundColor(page)
        web.setBackgroundColor(page)
        foot.setBackgroundColor(Color.parseColor(if (dark) "#1A202B" else "#FFFFFF"))
        WindowCompat.getInsetsController(window, root).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }

    fun save(name: String, text: String, done: (Boolean) -> Unit) {
        saving?.second?.invoke(false)
        saving = text to done
        try { create.launch(name) } catch (e: ActivityNotFoundException) { saving = null; done(false) }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun openPage() {
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        web = WebView(this)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            // The small sounds after an answer.
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            // The size it has in Chrome. The page is laid out for that.
            textZoom = 100
        }
        web.webViewClient = Pages()
        web.webChromeClient = Asks()
        bridge = Bridge(this, web)
        web.addJavascriptInterface(bridge, "MiCarnetAndroid")
        root.addView(web, 0, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        web.loadUrl(HOME)
    }

    private inner class Pages : WebViewClient() {
        private val files = WebViewAssetLoader.Builder().addPathHandler("/carnet/") { file(it) }.build()

        private fun file(path: String): WebResourceResponse {
            val type = typeOf(path)
            return try {
                WebResourceResponse(type, if (type.startsWith("text/") || type == "application/json") "utf-8" else null, 200, "OK", mapOf("Cache-Control" to "no-cache"), assets.open("www/$path"))
            } catch (_: IOException) {
                missing()
            }
        }

        private fun missing() = WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArray(0).inputStream())

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? = files.shouldInterceptRequest(request.url) ?: missing()

        /** A link to anywhere else opens in the browser, so no other page ever stands where the app's abilities are. */
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (request.url.host == HOST) return false
            if (request.url.scheme == "https") try { startActivity(Intent(Intent.ACTION_VIEW, request.url)) } catch (e: ActivityNotFoundException) { Log.w(TAG, "nothing opens a link", e) }
            return true
        }

        /** Android took the page's memory back, or it crashed. What was stored is safe; the page is opened anew. */
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            Log.w(TAG, "the page was closed by the system, crashed=${detail.didCrash()}")
            val now = SystemClock.elapsedRealtime()
            crashes.removeAll { it < now - 60_000 }
            crashes += now
            // A page that cannot stay up would otherwise be opened for ever.
            if (crashes.size > 3) finish() else recreate()
            return true
        }
    }

    private inner class Asks : WebChromeClient() {
        override fun onShowFileChooser(view: WebView, answer: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            chosen?.onReceiveValue(null)
            chosen = answer
            // A backup file is not always known as JSON, so every file can be chosen and the page checks what is in it.
            try { open.launch(arrayOf("*/*")) } catch (e: ActivityNotFoundException) { chosen = null; answer.onReceiveValue(null) }
            return true
        }

        override fun onConsoleMessage(m: ConsoleMessage): Boolean {
            if (BuildConfig.DEBUG) Log.i(TAG, "page: ${m.message()} (${m.sourceId()}:${m.lineNumber()})")
            return true
        }
    }
}

private fun typeOf(name: String): String = when (name.substringAfterLast('.', "")) {
    "html" -> "text/html"
    "js", "mjs" -> "text/javascript"
    "css" -> "text/css"
    "json" -> "application/json"
    "png" -> "image/png"
    "webp" -> "image/webp"
    "svg" -> "image/svg+xml"
    else -> "application/octet-stream"
}
