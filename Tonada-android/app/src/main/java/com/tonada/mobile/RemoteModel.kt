package com.tonada.mobile

import android.app.Application
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.tonada.mobile.core.Ent
import com.tonada.mobile.core.MqttClient
import com.tonada.mobile.core.PairInfo
import com.tonada.mobile.core.RemoteClient
import com.tonada.mobile.core.RemoteQueue
import com.tonada.mobile.core.RemoteState
import org.json.JSONArray
import org.json.JSONObject

/**
- Remote control of a Tonada running on a PC (docs/PROTOCOL.md). Only used by [RemoteActivity];
- the phone's own playback is the web interface itself, reached through [WebHost] for the transfers.
 */
object RemoteModel {
    private lateinit var app: Application
    private lateinit var prefs: Prefs
    private val main = Handler(Looper.getMainLooper())

    @set:JvmName("setPairProp")
    var pair by mutableStateOf<PairInfo?>(null)
        private set
    var status by mutableStateOf(MqttClient.Status.OFF)
    var detail by mutableStateOf<String?>(null)
    var state by mutableStateOf<RemoteState?>(null)
    var queue by mutableStateOf<RemoteQueue?>(null)
    val art = mutableStateMapOf<String, Bitmap>()
    private var rc: RemoteClient? = null

    val deviceName: String get() = prefs.deviceName
    val reachable: Boolean get() = status == MqttClient.Status.ONLINE && state?.off != true

    fun init(a: Application) {
        app = a
        prefs = Prefs(a)
        pair = prefs.loadPair()
    }

    fun msg(s: String) {
        main.post { Toast.makeText(app, s, Toast.LENGTH_SHORT).show() }
    }

    private val listener = object : RemoteClient.Listener {
        override fun onStatus(status: MqttClient.Status, detail: String?) {
            main.post {
                RemoteModel.status = status
                RemoteModel.detail = detail
            }
        }

        override fun onState(s: RemoteState) {
            main.post { state = s }
        }

        override fun onQueue(q: RemoteQueue) {
            main.post { queue = q }
        }

        override fun onArt(key: String, jpeg: ByteArray?) {
            if (jpeg == null || jpeg.isEmpty()) return
            val bmp = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size) ?: return
            main.post {
                if (art.size > 40) art.clear()
                art[key] = bmp
            }
        }

        override fun onAck(nonce: String, ok: Boolean, err: String?, miss: Int) {
            if (!ok) msg("El PC no pudo hacerlo" + (if (err.isNullOrBlank()) "" else ": $err"))
            else if (miss > 0) msg("$miss canciones no están en el PC")
        }
    }

    fun start() {
        val p = pair ?: return
        if (rc != null) return
        val c = RemoteClient(p, prefs.deviceId, prefs.deviceName, { OkHttpWs() }, listener)
        rc = c
        c.start()
    }

    fun stop() {
        rc?.stop()
        rc = null
        status = MqttClient.Status.OFF
    }

    fun setPair(p: PairInfo?) {
        stop()
        prefs.savePair(p)
        pair = p
        state = null
        queue = null
        art.clear()
        if (p != null) start()
    }

    fun setDeviceName(name: String) {
        prefs.deviceName = name.trim().ifEmpty { android.os.Build.MODEL ?: "Teléfono" }
        if (rc != null) {
            stop()
            start()
        }
    }

    // ------------------------------------------------------------------ commands
    fun toggle() { rc?.send("toggle") }
    fun next() { rc?.send("next") }
    fun prev() { rc?.send("prev") }
    fun seek(sec: Double) { rc?.send("seek", mapOf("pos" to sec)) }
    fun setVolume(v: Double) { rc?.send("vol", mapOf("v" to v.coerceIn(0.0, 1.0))) }
    fun sync() { rc?.send("sync") }

    fun toggleShuffle() {
        val s = state ?: return
        rc?.send("shuffle", mapOf("on" to !s.shuffle))
    }

    fun cycleRepeat() {
        val s = state ?: return
        val n = when (s.repeat) {
            "off" -> "all"
            "all" -> "one"
            else -> "off"
        }
        rc?.send("repeat", mapOf("m" to n))
    }

    fun toggleFav() {
        val s = state ?: return
        rc?.send("fav", mapOf("on" to !s.fav))
    }

    fun jump(index: Int, key: String) {
        rc?.send("jump", mapOf("i" to index, "k" to key))
    }

    // ------------------------------------------------------------------ transfers (through the web interface)
    /** What plays on this phone continues on the PC, at the same position. */
    fun sendToPc() {
        val c = rc
        if (c == null || !reachable) {
            msg("El PC no está conectado")
            return
        }
        WebHost.evalResult("window.__tnSnapshot&&window.__tnSnapshot()") { raw ->
            val s = WebHost.decodeString(raw)
            if (s.isNullOrEmpty()) {
                msg("El teléfono no está reproduciendo nada (o Tonada aún no está abierto)")
                return@evalResult
            }
            try {
                val o = JSONObject(s)
                val arr = o.getJSONArray("items")
                val items = ArrayList<Ent>()
                for (i in 0 until arr.length()) {
                    val e = arr.getJSONObject(i)
                    items.add(
                        Ent(
                            e.optString("k"), e.optString("a"), e.optString("t"), e.optString("ar"), e.optString("al"),
                            e.optInt("d"),
                        )
                    )
                }
                if (items.isEmpty()) return@evalResult
                c.playTracks(items, o.optInt("start"), o.optDouble("pos", 0.0), true, o.optString("name").ifEmpty { "Desde el teléfono" })
                WebHost.eval("try{P.pause(true)}catch(e){}")
                msg("Sonando en el PC")
            } catch (e: Exception) {
                msg("No se pudo enviar al PC")
            }
        }
    }

    /** What plays on the PC continues on this phone, at the same position. */
    fun bringToPhone() {
        val s = state
        val cur = s?.cur
        if (s == null || s.off || cur == null) {
            msg("El PC no está reproduciendo nada")
            return
        }
        val q = queue
        val items = JSONArray()
        var start = 0
        if (q != null && q.cur - q.off in q.items.indices && q.items[q.cur - q.off].k == cur.k) {
            for (e in q.items) items.put(JSONObject().put("k", e.k).put("a", e.a).put("d", e.d))
            start = q.cur - q.off
        } else {
            items.put(JSONObject().put("k", cur.k).put("a", cur.a).put("d", cur.d))
        }
        val m = JSONObject().put("items", items).put("start", start).put("pos", s.livePos(System.currentTimeMillis()))
            .put("play", s.playing).put("name", q?.name ?: "PC")
        WebHost.evalResult("window.__tnPlayEnts&&window.__tnPlayEnts(" + JSONObject.quote(m.toString()) + ")") { raw ->
            val r = WebHost.decodeString(raw)
            if (r == null) {
                msg("Abre primero Tonada en el teléfono")
            } else if (r.startsWith("ok:")) {
                rc?.send("pause")
                val miss = r.substring(3).toIntOrNull() ?: 0
                msg(if (miss > 0) "Sonando en el teléfono ($miss canciones no están aquí)" else "Sonando en el teléfono")
                main.post { MainActivity.instance?.let { a -> a.startActivity(android.content.Intent(a, MainActivity::class.java).addFlags(android.content.Intent.FLAG_ACTIVITY_SINGLE_TOP)) } }
            } else {
                msg("Esa música no está en el teléfono")
            }
        }
    }
}