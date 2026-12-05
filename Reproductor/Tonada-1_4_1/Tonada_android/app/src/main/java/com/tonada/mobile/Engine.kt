package com.tonada.mobile

import android.content.Context
import android.os.Build
import android.os.Environment
import java.io.File
import java.net.HttpURLConnection
import java.net.ServerSocket
import java.net.URL

/**
 * The Tonada engine: the very same Go program as the PC version (docs: app / *.go), cross-compiled for Linux
 * and shipped inside the APK as `libtonada.so` so that Android lets us execute it (nativeLibraryDir).
 * It serves the unchanged web interface on 127.0.0.1 and reads the music folders directly.
 */
object Engine {
    @Volatile var port = 0
    @Volatile var token = ""
    @Volatile var ready = false
    @Volatile var error: String? = null

    /** Increases every time the engine (re)starts, so the UI knows when to reload the page. */
    @Volatile var generation = 0
    private var proc: Process? = null
    private var dataDir: File? = null

    val origin: String get() = "http://127.0.0.1:$port"
    val url: String get() = "$origin/?k=$token"
    val key: String get() = "$generation:$port:$token"

    private fun tail(): String {
        val d = dataDir ?: return ""
        val sb = StringBuilder()
        for (n in listOf("engine.out", "tonada.log")) {
            try {
                val f = File(d, n)
                if (f.exists()) {
                    val lines = f.readLines()
                    sb.append("\n— ").append(n).append(" —\n").append(lines.takeLast(12).joinToString("\n"))
                }
            } catch (e: Exception) {
            }
        }
        return sb.toString()
    }

    private fun ping(): Boolean = try {
        val c = URL("$origin/api/ping").openConnection() as HttpURLConnection
        c.connectTimeout = 600
        c.readTimeout = 900
        c.setRequestProperty("X-Tonada-Token", token)
        val ok = c.responseCode == 200
        c.disconnect()
        ok
    } catch (e: Exception) {
        false
    }

    /** Starts the engine and waits until it answers. Blocking: call from a background thread. */
    @Synchronized
    fun start(ctx: Context) {
        if (ready && proc?.isAlive == true) return
        ready = false
        error = null
        try {
            val exe = File(ctx.applicationInfo.nativeLibraryDir, "libtonada.so")
            if (!exe.exists()) {
                error = "Esta versión de la app no incluye el motor para tu procesador (${Build.SUPPORTED_ABIS.joinToString()})."
                return
            }
            val data = File(ctx.filesDir, "tonada")
            data.mkdirs()
            dataDir = data
            val out = File(data, "engine.out")
            if (out.exists() && out.length() > 512 * 1024) out.delete()
            port = ServerSocket(0).use { it.localPort }
            Volumes.write(ctx)
            val home = Environment.getExternalStorageDirectory().absolutePath
            val pb = ProcessBuilder(
                exe.absolutePath, "--no-browser", "--embedded", "--parent-pid", android.os.Process.myPid().toString(),
                "--port", port.toString(), "--data", data.absolutePath,
            )
            val env = pb.environment()
            env["HOME"] = home
            env["TMPDIR"] = ctx.cacheDir.absolutePath
            env["TONADA_ANDROID"] = "1"
            env["TONADA_DATA"] = data.absolutePath
            pb.redirectErrorStream(true)
            pb.redirectOutput(ProcessBuilder.Redirect.appendTo(out))
            val p = pb.start()
            proc = p
            val t0 = System.currentTimeMillis()
            while (System.currentTimeMillis() - t0 < 25000) {
                if (!p.isAlive) {
                    error = "El motor se cerró al iniciar (código ${p.exitValue()})." + tail()
                    proc = null
                    return
                }
                val tf = File(data, "token")
                if (tf.exists()) {
                    token = try { tf.readText().trim() } catch (e: Exception) { "" }
                    if (token.isNotEmpty() && ping()) {
                        generation++
                        ready = true
                        return
                    }
                }
                Thread.sleep(150)
            }
            try { p.destroy() } catch (e: Exception) { }
            proc = null
            error = "El motor no respondió a tiempo." + tail()
        } catch (e: Exception) {
            error = "No se pudo iniciar el motor: ${e.message}" + tail()
        }
    }

    /** Blocks until the engine process ends. */
    fun waitExit() {
        try {
            proc?.waitFor()
        } catch (e: InterruptedException) {
        }
        ready = false
    }

    fun stop() {
        try {
            val c = URL("$origin/api/quit").openConnection() as HttpURLConnection
            c.requestMethod = "POST"
            c.doOutput = true
            c.connectTimeout = 600
            c.readTimeout = 900
            c.setRequestProperty("X-Tonada-Token", token)
            c.setRequestProperty("Content-Type", "application/json")
            c.outputStream.use { it.write("{}".toByteArray()) }
            c.responseCode
            c.disconnect()
        } catch (e: Exception) {
        }
        try {
            Thread.sleep(300)
            proc?.destroy()
        } catch (e: Exception) {
        }
        ready = false
    }
}
