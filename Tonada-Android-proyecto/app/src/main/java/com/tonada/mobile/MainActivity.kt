package com.tonada.mobile

import android.Manifest
import android.app.AlertDialog
import android.app.Application
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.webkit.WebChromeClient
import android.widget.FrameLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions

class TonadaApp : Application() {
    override fun onCreate() {
        super.onCreate()
        RemoteModel.init(this)
    }
}

/** Shows the unchanged Tonada interface (served by the engine) in a full-screen WebView. */
class MainActivity : ComponentActivity() {
    companion object {
        @Volatile
        var instance: MainActivity? = null
    }

    private val handler = Handler(Looper.getMainLooper())
    private lateinit var root: FrameLayout
    private lateinit var status: TextView
    private var proceeded = false
    private var waitingSettings = false
    private var started = false
    private var askedAllFiles = false // once per launch: without it the library would be empty

    private val permLauncher = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        afterRuntimePerms()
    }
    private val chooserLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val cb = WebHost.fileCb
        WebHost.fileCb = null
        cb?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(r.resultCode, r.data))
    }

    // QR scanner for linking devices (the result goes back to the page)
    private val scanLauncher = registerForActivityResult(ScanContract()) { r ->
        val txt = r.contents ?: ""
        WebHost.eval("window.__tnScan&&window.__tnScan(" + org.json.JSONObject.quote(txt) + ")")
    }

    fun scanQr() {
        scanLauncher.launch(
            ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                .setPrompt("Apunta al código QR de Tonada (en el PC o en otro teléfono)").setBeepEnabled(false),
        )
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        instance = this
        root = FrameLayout(this)
        root.setBackgroundColor(0xFF0F1115.toInt())
        status = TextView(this)
        status.text = "Iniciando Tonada…"
        status.setTextColor(0xFFECEEF4.toInt())
        status.textSize = 16f
        status.gravity = Gravity.CENTER
        status.setPadding(48, 48, 48, 48)
        status.setTextIsSelectable(true)
        root.addView(status, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        setContentView(root)

        WebHost.launchChooser = { i -> chooserLauncher.launch(i) }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                goBack()
            }
        })
        ensurePermissions()
    }

    private fun goBack() {
        val v = WebHost.view
        if (v == null || status.visibility == View.VISIBLE) {
            moveTaskToBack(true)
            return
        }
        v.evaluateJavascript("window.__tnBack&&window.__tnBack()") { r ->
            if (r != "true") moveTaskToBack(true)
        }
    }

    private fun pcVolumeKey(keyCode: Int) =
        (keyCode == android.view.KeyEvent.KEYCODE_VOLUME_UP || keyCode == android.view.KeyEvent.KEYCODE_VOLUME_DOWN) &&
            RemoteModel.activePc && RemoteModel.reachable && WebHost.view != null

    override fun onKeyUp(keyCode: Int, event: android.view.KeyEvent?): Boolean =
        if (pcVolumeKey(keyCode)) true else super.onKeyUp(keyCode, event)

    /** While the PC is the playback device, the volume keys change the PC's volume. */
    override fun onKeyDown(keyCode: Int, event: android.view.KeyEvent?): Boolean {
        if (pcVolumeKey(keyCode)) {
            WebHost.eval("window.__tnRCApi&&window.__tnRCApi.volKey(" + (if (keyCode == android.view.KeyEvent.KEYCODE_VOLUME_UP) 1 else -1) + ")")
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onStart() {
        super.onStart()
        started = true
        if (proceeded) {
            ensureService()
            handler.removeCallbacks(tick)
            handler.post(tick)
        }
    }

    override fun onStop() {
        super.onStop()
        started = false
        handler.removeCallbacks(tick)
    }

    override fun onResume() {
        super.onResume()
        Thread { Volumes.write(applicationContext) }.start()   // a card may have been inserted or removed
        if (waitingSettings) {
            waitingSettings = false
            proceed()
        }
    }

    override fun onDestroy() {
        handler.removeCallbacks(tick)
        WebHost.launchChooser = null
        WebHost.detach(this)
        if (instance === this) instance = null
        super.onDestroy()
    }

    // ------------------------------------------------------------------ permissions
    private fun prefs() = getSharedPreferences("tonada", MODE_PRIVATE)

    private fun ensurePermissions() {
        val need = ArrayList<String>()
        if (Build.VERSION.SDK_INT >= 33) {
            need += Manifest.permission.READ_MEDIA_AUDIO
            need += Manifest.permission.READ_MEDIA_IMAGES
            need += Manifest.permission.POST_NOTIFICATIONS
        } else {
            need += Manifest.permission.READ_EXTERNAL_STORAGE
            if (Build.VERSION.SDK_INT <= 29) need += Manifest.permission.WRITE_EXTERNAL_STORAGE
        }
        val missing = need.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isNotEmpty() && !prefs().getBoolean("askedRuntime", false)) {
            prefs().edit().putBoolean("askedRuntime", true).apply()
            permLauncher.launch(missing.toTypedArray())
        } else {
            afterRuntimePerms()
        }
    }

    /** "All files access" exists from Android 11; before that the normal storage permission is enough. */
    private fun hasAllFiles(): Boolean = Build.VERSION.SDK_INT < 30 || Environment.isExternalStorageManager()

    private fun afterRuntimePerms() {
        if (!hasAllFiles() && !askedAllFiles) {
            askedAllFiles = true
            AlertDialog.Builder(this)
                .setTitle("Acceso a tus archivos")
                .setMessage(
                    "Tonada es el mismo reproductor del PC: lee tus carpetas de música directamente, además de portadas, " +
                        "letras (.lrc) y etiquetas. Para eso Android pide el permiso «Acceso a todos los archivos».\n\n" +
                        "En la pantalla siguiente activa Tonada y vuelve atrás."
                )
                .setPositiveButton("Abrir ajustes") { _, _ ->
                    waitingSettings = true
                    try {
                        startActivity(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:$packageName")))
                    } catch (e: Exception) {
                        startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION))
                    }
                }
                .setNegativeButton("Ahora no") { _, _ -> proceed() }
                .setOnCancelListener { proceed() }
                .show()
        } else {
            proceed()
        }
    }

    // ------------------------------------------------------------------ engine + page
    private fun ensureService() {
        if (TonadaService.instance == null) TonadaService.start(this)
    }

    private fun proceed() {
        if (proceeded) return
        proceeded = true
        ensureService()
        if (started) {
            handler.removeCallbacks(tick)
            handler.post(tick)
        }
    }

    private val tick = object : Runnable {
        override fun run() {
            if (!proceeded || !started) return
            val err = Engine.error
            if (err != null) {
                showError(err)
            } else if (Engine.ready) {
                val v = WebHost.view
                if (v == null || v.parent !== root) attachWeb()
                if (status.visibility == View.VISIBLE) status.visibility = View.GONE
                if (WebHost.loadedKey != Engine.key) WebHost.load(application)
            } else if (TonadaService.instance == null) {
                ensureService()
            }
            handler.postDelayed(this, 500)
        }
    }

    private fun attachWeb() {
        WebHost.attach(this, root)
        status.visibility = View.GONE
    }

    private fun showError(msg: String) {
        status.visibility = View.VISIBLE
        status.bringToFront()
        status.text = msg + "\n\nToca aquí para reintentar."
        status.setOnClickListener {
            status.text = "Reiniciando…"
            status.setOnClickListener(null)
            ensureService()
            TonadaService.instance?.retryEngine()
        }
    }
}
