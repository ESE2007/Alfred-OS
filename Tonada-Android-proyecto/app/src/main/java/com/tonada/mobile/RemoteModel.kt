package com.tonada.mobile

import android.app.Application
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.widget.Toast
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.tonada.mobile.core.Ent
import com.tonada.mobile.core.Json
import com.tonada.mobile.core.MqttClient
import com.tonada.mobile.core.PairInfo
import com.tonada.mobile.core.RemoteClient
import com.tonada.mobile.core.RemoteQueue
import com.tonada.mobile.core.RemoteState
import org.json.JSONArray
import org.json.JSONObject

/**
 * Remote control of a Tonada running on a PC (docs/PROTOCOL.md). The connection lives as long as the app does
 * ([TonadaService] starts it); the page shows it as a second playback device (tonada-connect.js) and
 * Pairing / management lives inside the page (assets/tonada-connect.js) through the WebHost bridge.
 */
object RemoteModel {
    private lateinit var app: Application
    private lateinit var prefs: Prefs
    private val main = Handler(Looper.getMainLooper())

    var pair by mutableStateOf<PairInfo?>(null)
    var status by mutableStateOf(MqttClient.Status.OFF)
    var detail by mutableStateOf<String?>(null)
    var state by mutableStateOf<RemoteState?>(null)
    var queue by mutableStateOf<RemoteQueue?>(null)
    val art = mutableStateMapOf<String, Bitmap>()
    @Volatile private var rc: RemoteClient? = null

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

    // Mirrors for the page (read from any thread): the Compose state above is for the "Controlar mi PC" screen.
    @Volatile private var lastState: RemoteState? = null
    @Volatile private var lastQueue: RemoteQueue? = null
    private val artB64 = LinkedHashMap<String, String>()

    /** The other phones linked to the same PC, as last heard (so a reloaded page can show them at once). */
    private class Peer { var state: String? = null; var queue: String? = null; var rxAt = 0L }
    private val peers = LinkedHashMap<String, Peer>()

    /** True while the page has chosen the PC as the playback device (the volume keys then drive the PC). */
    @Volatile var activePc = false

    private val listener = object : RemoteClient.Listener {
        override fun onStatus(status: MqttClient.Status, detail: String?) {
            main.post {
                RemoteModel.status = status
                RemoteModel.detail = detail
            }
            pushConn(status, detail)
        }

        override fun onState(s: RemoteState) {
            lastState = s
            main.post { state = s }
            push("state", stateJson(s))
        }

        override fun onQueue(q: RemoteQueue) {
            lastQueue = q
            main.post { queue = q }
            push("queue", queueJson(q))
        }

        override fun onArt(key: String, jpeg: ByteArray?) {
            if (jpeg == null || jpeg.isEmpty()) return
            val b64 = Base64.encodeToString(jpeg, Base64.NO_WRAP)
            synchronized(artB64) {
                if (artB64.size > 12) artB64.remove(artB64.keys.first())
                artB64[key] = b64
            }
            push("art", JSONObject().put("k", key).put("d", "data:image/jpeg;base64,$b64").toString())
            val bmp = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size) ?: return
            main.post {
                if (art.size > 40) art.clear()
                art[key] = bmp
            }
        }

        override fun onPeer(m: Map<*, *>) {
            val did = m["did"] as? String ?: return
            val json = Json.stringify(m)
            val t = m["t"]
            if (t == "pstate" || t == "pqueue") synchronized(peers) {
                val e = peers.getOrPut(did) { Peer() }
                if (t == "pstate") { e.state = json; e.rxAt = System.currentTimeMillis() } else e.queue = json
                while (peers.size > 8) peers.remove(peers.keys.first())
            }
            push("peer", json)
        }

        override fun onPcCmd(m: Map<*, *>) {
            if (!WebHost.hasPage) { // nobody to run it: tell the PC instead of letting the command vanish
                publishPhone(JSONObject().put("t", "pack").put("n", m["n"]?.toString() ?: "").put("ok", false).put("err", "nopage").put("f", m["from"]?.toString() ?: "").toString())
                return
            }
            push("pcmd", Json.stringify(m))
        }

        override fun onAck(nonce: String, ok: Boolean, err: String?, miss: Int) {
            if (!ok) msg("El PC no pudo hacerlo" + (if (err.isNullOrBlank()) "" else ": $err"))
            else if (miss > 0) msg("$miss canciones no están en el PC")
        }
    }

    // ------------------------------------------------------------------ what the page sees
    private fun entJson(e: Ent?): JSONObject? =
        if (e == null) null else JSONObject().put("k", e.k).put("a", e.a).put("t", e.t).put("ar", e.ar).put("al", e.al).put("d", e.d)

    private fun stateJson(s: RemoteState): String = JSONObject()
        .put("name", s.name).put("off", s.off).put("playing", s.playing).put("pos", s.pos).put("dur", s.dur)
        .put("vol", s.vol).put("muted", s.muted).put("shuffle", s.shuffle).put("repeat", s.repeat).put("speed", s.speed)
        .put("fav", s.fav).put("cur", entJson(s.cur) ?: JSONObject.NULL).put("qi", s.qi).put("qn", s.qn).put("q", s.queueName)
        .put("age", maxOf(0L, System.currentTimeMillis() - s.rxAt)).toString()

    private fun queueJson(q: RemoteQueue): String {
        val a = JSONArray()
        for (e in q.items) a.put(entJson(e))
        return JSONObject().put("off", q.off).put("total", q.total).put("cur", q.cur).put("name", q.name).put("items", a).toString()
    }

    private fun connJson(st: MqttClient.Status, detail: String?): String = JSONObject()
        .put("paired", pair != null).put("name", pair?.name ?: "").put("status", st.name).put("detail", detail ?: "").toString()

    private fun push(kind: String, json: String) {
        WebHost.eval("window.__tnRC&&window.__tnRC('$kind',$json)")
    }

    private fun pushConn(st: MqttClient.Status, detail: String?) = push("conn", connJson(st, detail))

    /** Everything at once; the page asks for it when it loads. */
    fun snapshotJson(): String {
        val o = JSONObject()
        o.put("did", prefs.deviceId)
        o.put("conn", JSONObject(connJson(status, detail)))
        lastState?.let { o.put("state", JSONObject(stateJson(it))) }
        lastQueue?.let { o.put("queue", JSONObject(queueJson(it))) }
        val arts = JSONObject()
        synchronized(artB64) { for ((k, v) in artB64) arts.put(k, "data:image/jpeg;base64,$v") }
        o.put("art", arts)
        val ps = JSONArray()
        synchronized(peers) {
            val now = System.currentTimeMillis()
            for ((_, e) in peers) {
                val st = e.state ?: continue
                try {
                    val x = JSONObject().put("state", JSONObject(st).put("age", now - e.rxAt))
                    e.queue?.let { x.put("queue", JSONObject(it)) }
                    ps.put(x)
                } catch (ex: Exception) { }
            }
        }
        o.put("peers", ps)
        return o.toString()
    }

    fun start() {
        val p = pair ?: return
        if (rc != null) return
        lateinit var c: RemoteClient
        // late callbacks of a client that was stopped (or replaced by a new pairing) must not reach the page
        val gate = object : RemoteClient.Listener {
            override fun onStatus(status: MqttClient.Status, detail: String?) { if (rc === c) listener.onStatus(status, detail) }
            override fun onState(s: RemoteState) { if (rc === c) listener.onState(s) }
            override fun onQueue(q: RemoteQueue) { if (rc === c) listener.onQueue(q) }
            override fun onArt(key: String, jpeg: ByteArray?) { if (rc === c) listener.onArt(key, jpeg) }
            override fun onAck(nonce: String, ok: Boolean, err: String?, miss: Int) { if (rc === c) listener.onAck(nonce, ok, err, miss) }
            override fun onPcCmd(m: Map<*, *>) { if (rc === c) listener.onPcCmd(m) }
            override fun onPeer(m: Map<*, *>) { if (rc === c) listener.onPeer(m) }
        }
        c = RemoteClient(p, prefs.deviceId, prefs.deviceName, { OkHttpWs() }, gate)
        rc = c
        c.start()
    }

    fun stop() {
        // tell the PC this phone is leaving so it can take the music back at once (best effort)
        val c = rc
        if (c != null && c.online) try { c.publishPhone(mapOf("t" to "pstate", "off" to 1)) } catch (e: Exception) { }
        rc?.stop()
        rc = null
        status = MqttClient.Status.OFF
        pushConn(MqttClient.Status.OFF, null)
    }

    fun setPair(p: PairInfo?) {
        stop()
        prefs.savePair(p)
        pair = p
        state = null
        queue = null
        art.clear()
        lastState = null
        lastQueue = null
        synchronized(artB64) { artB64.clear() }
        if (p == null) activePc = false
        synchronized(peers) { peers.clear() }
        pushConn(MqttClient.Status.OFF, null)
        if (p != null) start()
    }

    /** The pairing as the page needs it: {paired, name, text (the QR text), room, broker, device, did}. */
    fun pairJson(): String {
        val p = pair
        val o = JSONObject()
        o.put("paired", p != null)
        o.put("device", prefs.deviceName)
        o.put("did", prefs.deviceId)
        if (p != null) {
            o.put("name", p.name)
            o.put("room", p.room)
            o.put("broker", p.broker)
            o.put("text", prefs.pairText(p))
        }
        return o.toString()
    }

    /** Joins the group of a code scanned / pasted from a PC OR from another phone (the same text). */
    fun pairFromText(text: String): String {
        val info = com.tonada.mobile.core.PairInfo.parse(text)
            ?: return JSONObject().put("ok", false).put("err", "invalid").toString()
        setPair(info)
        return JSONObject(pairJson()).put("ok", true).toString()
    }

    /** Starts a NEW private group on this phone (no PC needed): other phones join by scanning its code. */
    fun pairCreate(): String {
        val info = com.tonada.mobile.core.PairInfo(
            com.tonada.mobile.core.Crypto.randomHex(16),
            com.tonada.mobile.core.Crypto.b64uEncode(com.tonada.mobile.core.Crypto.randomBytes(32)),
            "wss://broker.hivemq.com:8884/mqtt",
            prefs.deviceName.take(24),
        )
        setPair(info)
        return JSONObject(pairJson()).put("ok", true).toString()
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

    // ------------------------------------------------------------------ from the page (JavascriptInterface thread)
    private fun toAny(v: Any?): Any? = when (v) {
        JSONObject.NULL -> null
        is JSONObject -> {
            val m = LinkedHashMap<String, Any?>()
            for (k in v.keys()) m[k] = toAny(v.get(k))
            m
        }
        is JSONArray -> (0 until v.length()).map { toAny(v.get(it)) }
        else -> v
    }

    /** `cmd` is a protocol command (docs/PROTOCOL.md); `json` its parameters. */
    @Suppress("UNCHECKED_CAST")
    fun command(cmd: String, json: String) {
        val params: Map<String, Any?> = try {
            (toAny(JSONObject(json.ifEmpty { "{}" })) as? Map<String, Any?>) ?: emptyMap()
        } catch (e: Exception) {
            emptyMap()
        }
        main.post { rc?.send(cmd, params) }
    }

    /** The page sends a command to ANOTHER phone (`to` = its device id). */
    @Suppress("UNCHECKED_CAST")
    fun peerCommand(to: String, cmd: String, json: String) {
        val params: Map<String, Any?> = try {
            (toAny(JSONObject(json.ifEmpty { "{}" })) as? Map<String, Any?>) ?: emptyMap()
        } catch (e: Exception) {
            emptyMap()
        }
        main.post { rc?.sendPeer(to, cmd, params) }
    }

    /** The page publishes this phone's own state for the PC (`pstate` / `pqueue` / `part` / `pack`). */
    @Suppress("UNCHECKED_CAST")
    fun publishPhone(json: String) {
        val m: Map<String, Any?> = try {
            (toAny(JSONObject(json)) as? Map<String, Any?>) ?: return
        } catch (e: Exception) {
            return
        }
        main.post { rc?.publishPhone(m) }
    }

    /** The transfers live in the page, which knows both queues; these are for the "Controlar mi PC" screen. */
    fun sendToPc() {
        if (!reachable) { msg("El PC no está conectado"); return }
        WebHost.eval("window.__tnRCApi&&window.__tnRCApi.toPc()")
    }

    fun bringToPhone() {
        if (!reachable) { msg("El PC no está conectado"); return }
        WebHost.eval("window.__tnRCApi&&window.__tnRCApi.toPhone()")
        main.post { MainActivity.instance?.let { a -> a.startActivity(android.content.Intent(a, MainActivity::class.java).addFlags(android.content.Intent.FLAG_ACTIVITY_SINGLE_TOP)) } }
    }
}
