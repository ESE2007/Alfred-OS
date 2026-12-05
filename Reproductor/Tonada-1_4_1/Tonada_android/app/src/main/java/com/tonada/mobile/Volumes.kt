package com.tonada.mobile

import android.content.Context
import android.os.Build
import android.os.Environment
import android.os.storage.StorageManager
import android.os.storage.StorageVolume
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Tells the engine which SD cards / USB drives are mounted. The engine is a plain Linux program and cannot reliably
 * discover them by itself on recent Android versions, so the app asks StorageManager and writes
 * <data>/volumes.json ([{"name","path"}]); the folder picker reads it every time it lists the drives.
 */
object Volumes {
    fun write(ctx: Context) {
        try {
            val data = File(ctx.filesDir, "tonada")
            data.mkdirs()
            val arr = JSONArray()
            val seen = HashSet<String>()
            fun add(name: String, path: String?) {
                if (path.isNullOrEmpty() || !path.startsWith("/") || path.startsWith("/storage/emulated") || path.startsWith("/storage/self")) return
                if (!seen.add(path)) return
                arr.put(JSONObject().put("name", name).put("path", path))
            }
            val sm = ctx.getSystemService(Context.STORAGE_SERVICE) as StorageManager
            for (v in sm.storageVolumes) {
                if (v.isPrimary || v.isEmulated) continue
                if (v.state != Environment.MEDIA_MOUNTED && v.state != Environment.MEDIA_MOUNTED_READ_ONLY) continue
                val label = try { v.getDescription(ctx) } catch (e: Exception) { null }
                val path = dirOf(v)
                add(label?.takeIf { it.isNotBlank() }?.let { "$it (${File(path ?: "").name})" } ?: "Tarjeta SD (${File(path ?: "").name})", path)
            }
            // fallback: the app-specific folders Android creates on every mounted volume
            for (f in ctx.getExternalFilesDirs(null)) {
                val p = f?.absolutePath ?: continue
                val root = p.substringBefore("/Android/", "")
                if (root.isNotEmpty()) add("Tarjeta SD (${File(root).name})", root)
            }
            File(data, "volumes.json").writeText(arr.toString())
        } catch (e: Exception) {
            // best effort: the engine also reads the mount table
        }
    }

    private fun dirOf(v: StorageVolume): String? =
        if (Build.VERSION.SDK_INT >= 30) v.directory?.absolutePath
        else try { StorageVolume::class.java.getMethod("getPath").invoke(v) as? String } catch (e: Exception) { null }
}
