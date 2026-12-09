package com.tonada.mobile

import android.annotation.SuppressLint
import android.app.Application
import android.content.Context
import android.content.Intent
import android.content.MutableContextWrapper
import android.graphics.Bitmap
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import org.json.JSONTokener

/**
 * Owns the one WebView that shows the (unchanged) Tonada interface. It outlives the activity, so music keeps
 * playing while the app is in the background or its window is closed; the activity just re-attaches it.
 */
object WebHost {
    private const val TAG = "TonadaWeb"
    private val main = Handler(Looper.getMainLooper())
    @Volatile private var wv: WebView? = null
    val hasPage: Boolean get() = wv != null
    private var wrapper: MutableContextWrapper? = null
    private var docStart: ScriptHandler? = null
    private var script: String = ""

    /** [Engine.key] of the page that is loaded in the WebView. */
    @Volatile var loadedKey = ""
    var activity: MainActivity? = null
    var fileCb: ValueCallback<Array<Uri>>? = null
    var launchChooser: ((Intent) -> Unit)? = null

    val view: WebView? get() = wv

    private fun buildScript(ctx: Context): String {
        val css = ctx.assets.open("tonada-mobile.css").bufferedReader().use { it.readText() }
        val js = ctx.assets.open("tonada-mobile.js").bufferedReader().use { it.readText() }
        val connect = ctx.assets.open("tonada-connect.js").bufferedReader().use { it.readText() }
        return "window.__TN_CSS=" + JSONObject.quote(css) + ";\n" + js + "\n" + connect
    }

    @SuppressLint("SetJavaScriptEnabled")
    fun ensure(app: Application): WebView {
        wv?.let { return it }
        val w = MutableContextWrapper(app)
        wrapper = w
        val v = WebView(w)
        v.setBackgroundColor(0xFF0F1115.toInt())
        val s = v.settings
        s.javaScriptEnabled = true
        s.domStorageEnabled = true
        s.mediaPlaybackRequiresUserGesture = false
        s.allowFileAccess = false
        s.allowContentAccess = false
        s.setSupportZoom(false)
        s.builtInZoomControls = false
        s.displayZoomControls = false
        s.useWideViewPort = true
        s.loadWithOverviewMode = false
        s.textZoom = 100
        s.userAgentString = s.userAgentString + " TonadaAndroid/1.0"
        WebView.setWebContentsDebuggingEnabled(true)
        v.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        v.overScrollMode = WebView.OVER_SCROLL_NEVER
        v.addJavascriptInterface(Bridge(), "TonadaAndroid")
        v.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val u = request.url
                if (u.host == "127.0.0.1") return false
                try {
                    val i = Intent(Intent.ACTION_VIEW, u).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    app.startActivity(i)
                } catch (e: Exception) {
                }
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                // fallback for WebViews without document-start scripts
                if (docStart == null && script.isNotEmpty()) view.evaluateJavascript(script, null)
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                Log.w(TAG, "renderer gone, crashed=${detail.didCrash()}")
                destroyView()
                loadedKey = "" // the activity notices and loads again
                return true
            }
        }
        v.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(m: ConsoleMessage): Boolean {
                Log.d(TAG, "${m.message()} (${m.sourceId()}:${m.lineNumber()})")
                return true
            }

            override fun onShowFileChooser(
                webView: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams,
            ): Boolean {
                fileCb?.onReceiveValue(null)
                fileCb = callback
                return try {
                    launchChooser?.invoke(params.createIntent())
                    launchChooser != null
                } catch (e: Exception) {
                    fileCb = null
                    callback.onReceiveValue(null)
                    false
                }
            }
        }
        wv = v
        return v
    }

    /** Loads the engine's page (with the Android styles and glue injected before the UI scripts run). */
    fun load(app: Application) {
        val v = ensure(app)
        script = buildScript(app)
        docStart?.remove()
        docStart = null
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            docStart = WebViewCompat.addDocumentStartJavaScript(v, script, setOf(Engine.origin))
        }
        loadedKey = Engine.key
        v.loadUrl(Engine.url)
    }

    fun attach(a: MainActivity, parent: FrameLayout) {
        val v = ensure(a.application)
        activity = a
        wrapper?.baseContext = a
        (v.parent as? ViewGroup)?.removeView(v)
        parent.addView(v, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        v.requestFocus()
    }

    fun detach(a: MainActivity) {
        val v = wv ?: return
        if (activity !== a && activity != null) return // a newer activity already took the view
        (v.parent as? ViewGroup)?.removeView(v)
        wrapper?.baseContext = a.applicationContext
        if (activity === a) activity = null
    }

    private fun destroyView() {
        RemoteModel.activePc = false // the page is gone: the volume keys go back to the phone
        val v = wv ?: return
        (v.parent as? ViewGroup)?.removeView(v)
        try {
            v.destroy()
        } catch (e: Exception) {
        }
        wv = null
        docStart = null
    }

    fun destroy() {
        main.post { destroyView() }
    }

    /** Runs JavaScript in the page (from any thread). */
    fun eval(js: String) {
        main.post { wv?.evaluateJavascript(js, null) }
    }

    /** Runs JavaScript and returns the raw JSON result, or null when there is no page. */
    fun evalResult(js: String, cb: (String?) -> Unit) {
        main.post {
            val v = wv
            if (v == null) cb(null) else v.evaluateJavascript(js) { r -> cb(r) }
        }
    }

    /** A JS string result comes back JSON-encoded ("\"abc\""); this returns the plain text. */
    fun decodeString(raw: String?): String? {
        if (raw == null || raw == "null") return null
        return try {
            JSONTokener(raw).nextValue() as? String
        } catch (e: Exception) {
            null
        }
    }

    /** Functions the page can call (window.TonadaAndroid). */
    class Bridge {
        @JavascriptInterface
        fun media(json: String) {
            TonadaService.instance?.onMedia(json)
        }

        @JavascriptInterface
        fun quit() {
            TonadaService.instance?.quit()
        }

        /** Everything the page needs to know about the paired PC (connection, state, queue, covers). */
        @JavascriptInterface
        fun rcGet(): String = RemoteModel.snapshotJson()

        /** A protocol command for the PC (docs/PROTOCOL.md) with its parameters as JSON. */
        @JavascriptInterface
        fun rc(cmd: String, json: String) {
            RemoteModel.command(cmd, json)
        }

        /** This phone's own state / queue / cover / acks for the PC (a JSON object with "t": pstate|pqueue|part|pack). */
        /** Sends a command to another phone linked to the same PC. */
        @JavascriptInterface
        fun rcPeer(to: String, cmd: String, json: String) {
            RemoteModel.peerCommand(to, cmd, json)
        }

        @JavascriptInterface
        fun rcPub(json: String) {
            RemoteModel.publishPhone(json)
        }

        /** The page tells whether the PC is the playback device (then the volume keys drive the PC). */
        @JavascriptInterface
        fun rcActive(on: Boolean) {
            RemoteModel.activePc = on
        }

        @JavascriptInterface
        fun toast(s: String) {
            RemoteModel.msg(s)
        }

        /** Pairing, all inside the page (there is no separate "Controlar mi PC" screen any more). */
        @JavascriptInterface
        fun pairGet(): String = RemoteModel.pairJson()

        @JavascriptInterface
        fun pairSet(text: String): String = RemoteModel.pairFromText(text)

        @JavascriptInterface
        fun pairCreate(): String = RemoteModel.pairCreate()

        @JavascriptInterface
        fun pairClear() {
            RemoteModel.setPair(null)
        }

        @JavascriptInterface
        fun deviceSet(name: String): String {
            RemoteModel.setDeviceName(name)
            return RemoteModel.pairJson()
        }

        /** Opens the camera; the result comes back to the page as window.__tnScan(text). */
        @JavascriptInterface
        fun scanQr() {
            main.post { activity?.scanQr() }
        }

        /** Old entry point kept for the page: opens the pairing sheet inside the page. */
        @JavascriptInterface
        fun openRemote() {
            eval("window.__tnRCApi&&window.__tnRCApi.openLink&&window.__tnRCApi.openLink()")
        }
    }
}
