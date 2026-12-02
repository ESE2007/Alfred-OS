package com.tonada.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.drawable.Icon
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Base64
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Foreground service of the app: runs the engine, and turns the page's Media Session (title, cover, play state)
 * into the system media notification, lock-screen / headset controls and audio focus.
 */
class TonadaService : Service() {
    companion object {
        const val CH = "tonada_playback"
        const val ID = 7
        const val A_TOGGLE = "com.tonada.mobile.TOGGLE"
        const val A_NEXT = "com.tonada.mobile.NEXT"
        const val A_PREV = "com.tonada.mobile.PREV"
        const val A_QUIT = "com.tonada.mobile.QUIT"

        @Volatile
        var instance: TonadaService? = null

        fun start(ctx: Context) {
            ContextCompat.startForegroundService(ctx, Intent(ctx, TonadaService::class.java))
        }
    }

    private class MediaState(
        val title: String = "", val artist: String = "", val album: String = "", val has: Boolean = false,
        val playing: Boolean = false, val posMs: Long = 0, val durMs: Long = 0, val rate: Float = 1f,
        val sub: String = "",
    )

    private val main = Handler(Looper.getMainLooper())
    private lateinit var nm: NotificationManager
    private lateinit var am: AudioManager
    private lateinit var session: MediaSession
    private var st = MediaState()
    private var art: Bitmap? = null
    private var artUrl = ""
    private var stopping = false
    private var engineThread: Thread? = null
    private var wake: PowerManager.WakeLock? = null
    private var focusReq: AudioFocusRequest? = null
    private var pausedByFocus = false

    // ------------------------------------------------------------------------ lifecycle
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
        nm = getSystemService(NotificationManager::class.java)
        am = getSystemService(AudioManager::class.java)
        val ch = NotificationChannel(CH, "Reproducción", NotificationManager.IMPORTANCE_LOW)
        ch.setShowBadge(false)
        nm.createNotificationChannel(ch)

        session = MediaSession(this, "Tonada")
        session.setCallback(object : MediaSession.Callback() {
            override fun onPlay() = js("play")
            override fun onPause() = js("pause")
            override fun onStop() = js("pause")
            override fun onSkipToNext() = js("nexttrack")
            override fun onSkipToPrevious() = js("previoustrack")
            override fun onSeekTo(pos: Long) = js("seekto", pos / 1000.0)
        })
        session.isActive = true
        updateSession()
        startForeground(ID, buildNotification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        ContextCompat.registerReceiver(
            this, noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        startEngine()
        RemoteModel.start() // the paired PC, as a second playback device in the page
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            A_TOGGLE -> js(if (st.playing) "pause" else "play")
            A_NEXT -> js("nexttrack")
            A_PREV -> js("previoustrack")
            A_QUIT -> quit()
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        instance = null
        try {
            unregisterReceiver(noisy)
        } catch (e: Exception) {
        }
        abandonFocus()
        releaseWake()
        session.release()
        super.onDestroy()
    }

    /** Closes everything: engine, page, notification. */
    fun quit() {
        stopping = true
        RemoteModel.stop()
        Thread {
            Engine.stop()
            main.post {
                WebHost.destroy()
                MainActivity.instance?.finishAndRemoveTask()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                main.postDelayed({ android.os.Process.killProcess(android.os.Process.myPid()) }, 400)
            }
        }.start()
    }

    // ------------------------------------------------------------------------ engine
    private fun startEngine() {
        if (engineThread?.isAlive == true) return
        val t = Thread {
            var crashes = 0
            var since = System.currentTimeMillis()
            while (!stopping) {
                Engine.start(applicationContext)
                if (!Engine.ready) break // the error stays visible in the activity
                Engine.waitExit()
                if (stopping) break
                val now = System.currentTimeMillis()
                if (now - since > 60000) {
                    crashes = 0
                    since = now
                }
                if (++crashes > 4) {
                    Engine.error = "El motor se cerró varias veces seguidas."
                    break
                }
                try {
                    Thread.sleep(800)
                } catch (e: InterruptedException) {
                    break
                }
            }
        }
        t.name = "tonada-engine"
        engineThread = t
        t.start()
    }

    /** Called by the activity when the user taps "retry" after an engine error. */
    fun retryEngine() {
        Engine.error = null
        startEngine()
    }

    // ------------------------------------------------------------------------ media session
    private fun js(action: String, arg: Double = 0.0) {
        WebHost.eval("window.__tnMedia&&window.__tnMedia('$action',$arg)")
    }

    private val noisy = object : BroadcastReceiver() {
        override fun onReceive(c: Context?, i: Intent?) {
            if (st.playing) js("noisy")
        }
    }

    /** `json` comes from the page: {title, artist, album, art, playing, pos, dur, rate, has} */
    fun onMedia(json: String) {
        main.post {
            try {
                apply(JSONObject(json))
            } catch (e: Exception) {
            }
        }
    }

    private var remoteMode = false // the page reported the PC (not this phone) as the playing device

    private fun apply(o: JSONObject) {
        val remote = o.optBoolean("remote")
        val was = st.playing && !remoteMode // was the PHONE playing
        val wasRemote = remoteMode
        remoteMode = remote
        st = MediaState(
            title = o.optString("title"), artist = o.optString("artist"), album = o.optString("album"),
            has = o.optBoolean("has"), playing = o.optBoolean("playing"),
            posMs = (o.optDouble("pos", 0.0) * 1000).toLong(), durMs = (o.optDouble("dur", 0.0) * 1000).toLong(),
            rate = o.optDouble("rate", 1.0).toFloat(), sub = o.optString("sub"),
        )
        val newArt = o.optString("art")
        if (newArt != artUrl) {
            artUrl = newArt
            art = null
            if (newArt.startsWith("data:")) art = decodeDataUrl(newArt) else if (newArt.isNotEmpty()) fetchArt(newArt)
        }
        refresh()
        // "remote": the music plays on the PC, so this phone must not hold audio focus. It does keep the CPU awake:
        // with the screen off the connection to the PC (and the lock-screen buttons that drive it) would otherwise stall.
        if (remote) {
            abandonFocus()
            acquireWake()
        } else if (st.playing && !was) {
            requestFocus()
            acquireWake()
        } else if (!st.playing && (was || wasRemote)) {
            if (!pausedByFocus) abandonFocus()
            releaseWake()
        }
    }

    private fun decodeDataUrl(u: String): Bitmap? = try {
        val b = Base64.decode(u.substring(u.indexOf(',') + 1), Base64.DEFAULT)
        BitmapFactory.decodeByteArray(b, 0, b.size)
    } catch (e: Exception) {
        null
    }

    private fun fetchArt(url: String) {
        Thread {
            try {
                val c = URL(url).openConnection() as HttpURLConnection
                c.connectTimeout = 2000
                c.readTimeout = 4000
                c.setRequestProperty("X-Tonada-Token", Engine.token)
                val bmp = c.inputStream.use { BitmapFactory.decodeStream(it) }
                c.disconnect()
                main.post {
                    if (url == artUrl && bmp != null) {
                        art = bmp
                        refresh()
                    }
                }
            } catch (e: Exception) {
            }
        }.start()
    }

    private fun refresh() {
        updateSession()
        nm.notify(ID, buildNotification())
    }

    private fun updateSession() {
        val md = MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, st.title)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, st.artist)
            .putString(MediaMetadata.METADATA_KEY_ALBUM, st.album)
            .putLong(MediaMetadata.METADATA_KEY_DURATION, st.durMs)
        art?.let { md.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, it) }
        session.setMetadata(md.build())
        val state = when {
            !st.has -> PlaybackState.STATE_NONE
            st.playing -> PlaybackState.STATE_PLAYING
            else -> PlaybackState.STATE_PAUSED
        }
        val actions = PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or
            PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS or PlaybackState.ACTION_SEEK_TO or
            PlaybackState.ACTION_STOP
        session.setPlaybackState(
            PlaybackState.Builder().setActions(actions).setState(state, st.posMs, if (st.playing) st.rate else 0f).build()
        )
    }

    private fun action(res: Int, title: String, a: String): Notification.Action {
        val pi = PendingIntent.getService(
            this, a.hashCode(), Intent(this, TonadaService::class.java).setAction(a),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return Notification.Action.Builder(Icon.createWithResource(this, res), title, pi).build()
    }

    private fun buildNotification(): Notification {
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val b = Notification.Builder(this, CH)
            .setSmallIcon(R.drawable.ic_notif)
            .setContentTitle(if (st.has && st.title.isNotEmpty()) st.title else "Tonada")
            .setContentText(
                if (st.has) listOf(st.artist, st.album).filter { it.isNotEmpty() }.joinToString(" · ") else "Lista para reproducir"
            )
            .setContentIntent(open)
            .setOngoing(st.playing)
            .setSubText(if (st.sub.isNotEmpty()) st.sub else null)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOnlyAlertOnce(true)
        art?.let { b.setLargeIcon(it) }
        b.addAction(action(R.drawable.ic_prev, "Anterior", A_PREV))
        b.addAction(action(if (st.playing) R.drawable.ic_pause else R.drawable.ic_play, if (st.playing) "Pausa" else "Reproducir", A_TOGGLE))
        b.addAction(action(R.drawable.ic_next, "Siguiente", A_NEXT))
        b.addAction(action(R.drawable.ic_close, "Cerrar", A_QUIT))
        b.setStyle(Notification.MediaStyle().setMediaSession(session.sessionToken).setShowActionsInCompactView(0, 1, 2))
        return b.build()
    }

    // ------------------------------------------------------------------------ audio focus / wake lock
    private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
        when (change) {
            AudioManager.AUDIOFOCUS_LOSS -> {
                pausedByFocus = false
                js("pause")
            }
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> if (st.playing) {
                pausedByFocus = true
                js("pause")
            }
            AudioManager.AUDIOFOCUS_GAIN -> if (pausedByFocus) {
                pausedByFocus = false
                js("play")
            }
        }
    }

    private fun requestFocus() {
        if (focusReq != null) return
        val r = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(
                AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build()
            )
            .setOnAudioFocusChangeListener(focusListener, main)
            .build()
        focusReq = r
        am.requestAudioFocus(r)
    }

    private fun abandonFocus() {
        focusReq?.let { am.abandonAudioFocusRequest(it) }
        focusReq = null
        pausedByFocus = false
    }

    private fun acquireWake() {
        if (wake?.isHeld == true) return
        val pm = getSystemService(PowerManager::class.java)
        wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "tonada:playback").also { it.acquire(6 * 60 * 60 * 1000L) }
    }

    private fun releaseWake() {
        try {
            if (wake?.isHeld == true) wake?.release()
        } catch (e: Exception) {
        }
        wake = null
    }
}
