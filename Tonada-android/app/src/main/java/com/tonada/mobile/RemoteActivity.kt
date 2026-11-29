package com.tonada.mobile

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Computer
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.MusicNote
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.Repeat
import androidx.compose.material.icons.filled.RepeatOne
import androidx.compose.material.icons.filled.Shuffle
import androidx.compose.material.icons.filled.SkipNext
import androidx.compose.material.icons.filled.SkipPrevious
import androidx.compose.material.icons.filled.VolumeUp
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import com.tonada.mobile.core.MqttClient
import com.tonada.mobile.core.PairInfo
import kotlinx.coroutines.delay

/** "Controlar mi PC": pair with a Tonada on a PC and drive it from here (over the encrypted relay). */
class RemoteActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            TonadaTheme {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    RemoteScreen(onBack = { finish() })
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        RemoteModel.start()
    }

    override fun onStop() {
        super.onStop()
        RemoteModel.stop()
    }
}

private fun link(text: String): Boolean {
    val p = PairInfo.parse(text)
    if (p == null) {
        RemoteModel.msg("Ese código no es de Tonada")
        return false
    }
    RemoteModel.setPair(p)
    RemoteModel.msg("Vinculado con " + p.name)
    return true
}

private fun fmt(sec: Double): String {
    val s = if (sec.isNaN() || sec < 0) 0 else sec.toInt()
    return "%d:%02d".format(s / 60, s % 60)
}

@Composable
private fun RemoteScreen(onBack: () -> Unit) {
    val pair = RemoteModel.pair
    val dim = MaterialTheme.colorScheme.onSurfaceVariant
    var pasted by remember { mutableStateOf("") }
    var confirmUnlink by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf(RemoteModel.deviceName) }
    val scan = rememberLauncherForActivityResult(ScanContract()) { r ->
        val txt = r.contents
        if (txt != null) link(txt)
    }

    LazyColumn(Modifier.fillMaxSize(), contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp)) {
        item {
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Volver") }
                Text("Controlar mi PC", style = MaterialTheme.typography.titleLarge)
            }
            Spacer(Modifier.height(8.dp))
        }

        if (pair == null) {
            item {
                Text(
                    "Controla desde el teléfono el Tonada de tu PC, por internet (no hace falta la misma red). " +
                        "En el PC abre Ajustes → Control remoto móvil, activa «Activar control remoto móvil» y pulsa «Mostrar código QR…».",
                    color = dim,
                )
                Spacer(Modifier.height(14.dp))
                Button(
                    onClick = {
                        scan.launch(
                            ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                                .setPrompt("Apunta al código QR de Tonada en el PC").setBeepEnabled(false)
                        )
                    },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Icon(Icons.Filled.QrCodeScanner, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text("Escanear código QR")
                }
                Spacer(Modifier.height(12.dp))
                OutlinedTextField(
                    value = pasted, onValueChange = { pasted = it }, maxLines = 3, modifier = Modifier.fillMaxWidth(),
                    label = { Text("…o pega aquí el código (tonada://pair?…)") },
                )
                Spacer(Modifier.height(8.dp))
                OutlinedButton(
                    onClick = { if (link(pasted)) pasted = "" }, enabled = pasted.isNotBlank(), modifier = Modifier.fillMaxWidth(),
                ) { Text("Vincular con el código") }
            }
        } else {
            val s = RemoteModel.state
            val online = RemoteModel.status == MqttClient.Status.ONLINE
            val statusText = when {
                online && s?.off == true -> "Tonada está cerrado en el PC"
                online && s == null -> "Conectado, esperando al PC…"
                online -> "En línea"
                RemoteModel.status == MqttClient.Status.CONNECTING -> "Conectando…"
                else -> "Sin conexión" + (RemoteModel.detail?.let { " ($it)" } ?: "")
            }
            item {
                Row(
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(MaterialTheme.colorScheme.surfaceVariant).padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Filled.Computer, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                    Spacer(Modifier.width(12.dp))
                    Column {
                        Text(pair.name, fontWeight = FontWeight.Medium)
                        Text(statusText, style = MaterialTheme.typography.bodySmall, color = dim)
                    }
                }
                Spacer(Modifier.height(16.dp))
            }

            val cur = s?.cur
            if (s != null && !s.off && cur != null) {
                item { NowBlock() }
            } else {
                item {
                    Text(
                        if (online) "El PC no está reproduciendo nada." else "Esperando la conexión con el PC.",
                        color = dim, modifier = Modifier.padding(vertical = 8.dp),
                    )
                }
            }

            item {
                Spacer(Modifier.height(12.dp))
                Button(onClick = { RemoteModel.sendToPc() }, enabled = RemoteModel.reachable, modifier = Modifier.fillMaxWidth()) {
                    Text("Seguir en el PC lo que suena aquí")
                }
                Spacer(Modifier.height(8.dp))
                OutlinedButton(onClick = { RemoteModel.bringToPhone() }, enabled = RemoteModel.reachable, modifier = Modifier.fillMaxWidth()) {
                    Text("Traer al teléfono lo que suena en el PC")
                }
                Spacer(Modifier.height(4.dp))
                Text(
                    "Las canciones se reconocen por nombre de archivo y tamaño (o por título y artista): las dos bibliotecas deben tener los mismos archivos.",
                    style = MaterialTheme.typography.bodySmall, color = dim,
                )
            }

            val q = RemoteModel.queue
            if (q != null && q.items.isNotEmpty()) {
                item {
                    Spacer(Modifier.height(20.dp))
                    Text("Cola del PC · " + q.total + " canciones", style = MaterialTheme.typography.titleMedium)
                    Spacer(Modifier.height(4.dp))
                }
                items(q.items.size, key = { q.off + it }) { i ->
                    val e = q.items[i]
                    val idx = q.off + i
                    val current = idx == q.cur
                    Column(Modifier.fillMaxWidth().clickable { RemoteModel.jump(idx, e.k) }.padding(vertical = 8.dp)) {
                        Text(
                            e.t, maxLines = 1, overflow = TextOverflow.Ellipsis,
                            color = if (current) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                        )
                        Text(e.ar, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall, color = dim)
                    }
                }
            }

            item {
                Spacer(Modifier.height(24.dp))
                Text("Vinculación", style = MaterialTheme.typography.titleMedium)
                Spacer(Modifier.height(4.dp))
                Text(
                    "Cifrada de extremo a extremo. Relé: " + pair.broker,
                    style = MaterialTheme.typography.bodySmall, color = dim,
                )
                Spacer(Modifier.height(8.dp))
                OutlinedButton(onClick = { confirmUnlink = true }, modifier = Modifier.fillMaxWidth()) { Text("Desvincular") }
                Spacer(Modifier.height(16.dp))
                OutlinedTextField(
                    value = name, onValueChange = { name = it }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                    label = { Text("Nombre de este teléfono (lo ve el PC)") },
                )
                Spacer(Modifier.height(8.dp))
                OutlinedButton(
                    onClick = {
                        RemoteModel.setDeviceName(name)
                        name = RemoteModel.deviceName
                        RemoteModel.msg("Nombre guardado")
                    },
                    modifier = Modifier.fillMaxWidth(),
                ) { Text("Guardar nombre") }
                Spacer(Modifier.height(24.dp))
            }
        }
    }

    if (confirmUnlink) {
        AlertDialog(
            onDismissRequest = { confirmUnlink = false },
            title = { Text("¿Desvincular?") },
            text = { Text("Dejarás de poder controlar este PC hasta que lo vincules otra vez con su código QR.") },
            confirmButton = {
                TextButton(onClick = {
                    confirmUnlink = false
                    RemoteModel.setPair(null)
                }) { Text("Desvincular") }
            },
            dismissButton = { TextButton(onClick = { confirmUnlink = false }) { Text("Cancelar") } },
        )
    }
}

/** Now playing on the PC: cover, title, position, transport controls, volume. */
@Composable
private fun NowBlock() {
    val s = RemoteModel.state ?: return
    val cur = s.cur ?: return
    val accent = MaterialTheme.colorScheme.primary
    val dim = MaterialTheme.colorScheme.onSurfaceVariant
    val pos by produceState(0.0, s) {
        while (true) {
            value = RemoteModel.state?.livePos(System.currentTimeMillis()) ?: 0.0
            delay(400)
        }
    }
    var drag by remember { mutableStateOf<Float?>(null) }
    var vdrag by remember { mutableStateOf<Float?>(null) }
    var lastSent by remember { mutableStateOf(0L) }
    val dur = if (s.dur > 1.0) s.dur else 1.0
    val shown = (drag ?: pos.toFloat()).coerceIn(0f, dur.toFloat())
    val bmp = RemoteModel.art[cur.k]

    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(
            Modifier.size(220.dp).clip(RoundedCornerShape(14.dp)).background(MaterialTheme.colorScheme.surfaceVariant),
            contentAlignment = Alignment.Center,
        ) {
            if (bmp != null) {
                Image(bitmap = bmp.asImageBitmap(), contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
            } else {
                Icon(Icons.Filled.MusicNote, contentDescription = null, tint = dim)
            }
        }
        Spacer(Modifier.height(12.dp))
        Text(cur.t, style = MaterialTheme.typography.titleLarge, maxLines = 2, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center)
        Text(
            listOf(cur.ar, cur.al).filter { it.isNotEmpty() }.joinToString(" · "),
            color = dim, maxLines = 1, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center,
        )
        Slider(
            value = shown, valueRange = 0f..dur.toFloat(),
            onValueChange = { drag = it },
            onValueChangeFinished = {
                drag?.let { RemoteModel.seek(it.toDouble()) }
                drag = null
            },
        )
        Row(Modifier.fillMaxWidth()) {
            Text(fmt(shown.toDouble()), style = MaterialTheme.typography.bodySmall, color = dim)
            Spacer(Modifier.weight(1f))
            Text(fmt(dur), style = MaterialTheme.typography.bodySmall, color = dim)
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly, verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = { RemoteModel.toggleShuffle() }) {
                Icon(Icons.Filled.Shuffle, contentDescription = "Aleatorio", tint = if (s.shuffle) accent else dim)
            }
            IconButton(onClick = { RemoteModel.prev() }, modifier = Modifier.size(52.dp)) {
                Icon(Icons.Filled.SkipPrevious, contentDescription = "Anterior", modifier = Modifier.size(34.dp))
            }
            Box(
                Modifier.size(64.dp).clip(CircleShape).background(accent).clickable { RemoteModel.toggle() },
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    if (s.playing) Icons.Filled.Pause else Icons.Filled.PlayArrow, contentDescription = "Reproducir o pausar",
                    modifier = Modifier.size(38.dp), tint = Color.White,
                )
            }
            IconButton(onClick = { RemoteModel.next() }, modifier = Modifier.size(52.dp)) {
                Icon(Icons.Filled.SkipNext, contentDescription = "Siguiente", modifier = Modifier.size(34.dp))
            }
            IconButton(onClick = { RemoteModel.cycleRepeat() }) {
                Icon(
                    if (s.repeat == "one") Icons.Filled.RepeatOne else Icons.Filled.Repeat, contentDescription = "Repetir",
                    tint = if (s.repeat == "off") dim else accent,
                )
            }
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Filled.VolumeUp, contentDescription = "Volumen del PC", tint = dim)
            Slider(
                value = vdrag ?: s.vol.toFloat().coerceIn(0f, 1f), valueRange = 0f..1f, modifier = Modifier.weight(1f),
                onValueChange = {
                    vdrag = it
                    val t = System.currentTimeMillis()
                    if (t - lastSent > 150) {
                        lastSent = t
                        RemoteModel.setVolume(it.toDouble())
                    }
                },
                onValueChangeFinished = {
                    vdrag?.let { RemoteModel.setVolume(it.toDouble()) }
                    vdrag = null
                },
            )
            IconButton(onClick = { RemoteModel.toggleFav() }) {
                Icon(
                    if (s.fav) Icons.Filled.Favorite else Icons.Filled.FavoriteBorder, contentDescription = "Favorita",
                    tint = if (s.fav) accent else dim,
                )
            }
        }
    }
}
