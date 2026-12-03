# Tonada Remote – protocolo v1

Control remoto del reproductor del PC desde la app móvil, desde cualquier red, sin servidor propio.
Los mensajes viajan por un broker **MQTT público** (MQTT 3.1.1 sobre WebSocket seguro) y van **cifrados de extremo a extremo**:
el broker solo ve bytes aleatorios.

## 1. Vinculación (QR)
El PC genera una vez `room` (16 bytes aleatorios, 32 hex) y `key` (32 bytes aleatorios, AES-256).
QR / código de texto:

```
tonada://pair?v=1&r=<room hex>&k=<key base64url sin relleno>&b=<url del broker, urlencoded>&n=<nombre del PC, urlencoded>
```
Cualquiera que tenga room+key puede controlar el PC: el QR es una contraseña. "Desvincular todo" genera un room y key nuevos.

## 2. Transporte
- Broker por defecto: `wss://broker.hivemq.com:8884/mqtt` (también `wss://broker.emqx.io:8084/mqtt`, `wss://test.mosquitto.org:8081/`).
- Sub-protocolo WebSocket `mqtt`. Solo QoS 0. Keep-alive 30 s (PINGREQ cada 15 s). Sesión limpia.
- Temas (room = hex de 32 caracteres):
  - `tonada/v1/<room>/pc`  PC → móviles  (`state` con *retain*, `queue`, `art`, `ack`)
  - `tonada/v1/<room>/m`   móviles → PC  (`cmd`)
- El PC registra un *last will* en `/pc` (retain) con un `state` cifrado `{t:"state",off:1,ts:0}` para marcarse desconectado.
  Al detener el remoto limpiamente publica ese mismo `state` con `off:1`.

## 3. Cifrado de cada mensaje
`payload = IV(12 bytes aleatorios) ‖ AES-256-GCM(JSON UTF-8)` donde el resultado de GCM es `ciphertext ‖ tag(16)`,
con **AAD = el nombre del tema en UTF-8**. (Web Crypto: `tagLength:128, additionalData`. Java: `GCMParameterSpec(128, iv)` + `updateAAD`.)
Un mensaje que no descifra se descarta en silencio.

## 4. Mensajes (JSON)
Todos llevan `"t"` (tipo) y `"ts"` (ms epoch del emisor).

### PC → móvil
`state` (cada cambio y cada 5 s):
```
{t:"state", v:1, ts, name, off?:1,
 playing:bool, pos:seg, dur:seg, vol:0..1, muted:bool, shuffle:bool, repeat:"off"|"all"|"one",
 speed:1.0, fav:bool, cur:Ent|null, qi:int, qn:int, q:"nombre de la cola"}
```
La posición actual se interpola en el móvil: `pos + (ahora - tiempo_de_recepción)` si `playing`.

`queue` (al cambiar o ante `sync`): `{t:"queue", ts, off:int, total:int, cur:int, name, items:[Ent]}`
(`items` es una ventana de ≤300 pistas que empieza en el índice absoluto `off`; `cur` es el índice absoluto actual.)

`art` (al cambiar la pista o ante `sync`): `{t:"art", ts, k:<Ent.k>, d:<JPEG 96×96 en base64url, "" si no hay>}`

`ack`: `{t:"ack", ts, n:<nonce del comando>, ok:bool, err?:string, miss?:int}`

### Ent (pista)
`{k, a, t, ar, al, d}` — título `t`, artista `ar`, álbum `al`, duración `d` (s, entero) y dos claves de identidad:
- `k` (principal): `"f:" + nombreDeArchivo.toLowerCase() + "|" + tamañoEnBytes`
- `a` (alternativa): `"t:" + norm(artista) + "|" + norm(título)`

`norm(s)`: Unicode NFD → quitar marcas combinantes (`\p{M}`) → minúsculas → conservar solo letras y dígitos (`\p{L}\p{N}`).
El artista desconocido (`<unknown>`, "Artista desconocido", vacío) se normaliza como cadena vacía.
Como el usuario tiene **los mismos archivos** en PC y móvil, las pistas se emparejan por `k`; si no coincide, por `a` (con duración ±3 s).

### móvil → PC
`cmd`: `{t:"cmd", ts, n:<nonce 16 hex>, did:<id del móvil>, dn:<nombre del móvil>, c:<comando>, ...}`
El PC ignora comandos con |ts − ahora| > 5 min o con `n` ya visto (anti-repetición).

| `c` | parámetros | efecto |
|---|---|---|
| `hello` / `sync` | – | el PC publica `state`, `queue` y `art` |
| `hb` | – | latido (presencia del móvil) |
| `toggle` `play` `pause` `next` `prev` | – | transporte |
| `seek` | `pos` (s) | |
| `vol` | `v` 0..1 | |
| `shuffle` | `on` bool | |
| `repeat` | `m` "off"/"all"/"one" | |
| `fav` | `on` bool | |
| `jump` | `i` índice absoluto en la cola, `k` clave de verificación | salta a esa pista |
| `playTracks` | `items:[{k,a,d}]`, `start`, `pos` (s), `play` bool, `name` | reemplaza la cola y reproduce (transferir reproducción al PC) |
| `enqueue` | `items`, `where` "next"/"end" | añade a la cola |

## 5. Transferir reproducción
- **Móvil → PC**: el móvil envía `playTracks` con su cola, pista actual y posición; luego pausa su reproductor local.
- **PC → móvil**: el móvil toma `queue`, `cur` y `pos` del último `state`, resuelve las pistas en su biblioteca local y reproduce; luego envía `pause` al PC.

## 6. Canal inverso: el PC controla al teléfono (v1, retrocompatible)
El teléfono también puede ser un **dispositivo de reproducción** que el PC elige ("Reproducir en…"). Se usan los mismos dos temas y el mismo cifrado (AAD = tema); no hace falta volver a vincular y las apps antiguas simplemente ignoran estos mensajes.

### teléfono → PC (tema `/m`, **no retenido**)
Todos llevan `did` (id del móvil), `dn` (nombre) y `ts`.

| `t` | contenido |
|---|---|
| `pstate` | estado propio: `playing, pos, dur, vol, muted, shuffle, repeat ("off"/"all"/"one"), speed, fav, cur` (Ent), `qi` (índice en la cola), `qn` (tamaño), `q` (nombre de la cola). Se publica al cambiar y cada 5 s. |
| `pqueue` | `off, total, cur, name, items:[Ent]` (ventana de hasta 300 pistas) |
| `part` | `{k, d}` carátula 96 px JPEG base64url de la pista `k` |
| `pack` | respuesta a un `pcmd`: `{n, ok, err?, …}` |

El PC considera "en línea" a un teléfono si su último mensaje (incluido el `hb` de 40 s) tiene < 55 s; pasados ~100 s lo da por perdido y la reproducción vuelve al PC.

### PC → teléfono (tema `/pc`, **no retenido**)
`pcmd`: `{t:"pcmd", ts, n:<nonce>, to:<did>|"*", c, …}` con el mismo conjunto de comandos de §4 (`toggle play pause next prev seek vol shuffle repeat fav jump playTracks enqueue`) más `sync` (el teléfono vuelve a publicar `pstate`, `pqueue` y `part`). El teléfono ignora los `pcmd` con |ts − ahora| > 5 min, con `n` repetido o con `to` ajeno.

### Reglas de exclusividad
Solo suena un dispositivo: el último que empieza a reproducir gana y el otro se pausa. Al pasar la música se envía `playTracks` (cola, pista, segundo) y el origen se pausa. Si el dispositivo elegido desaparece (`off`/sin señal), la reproducción vuelve al otro.

### 6.4 Teléfono ↔ teléfono (varios móviles vinculados al mismo PC)
Cualquier teléfono vinculado a la misma sala puede elegir a otro teléfono como dispositivo de reproducción, **sin que el PC intervenga** (el PC solo hace falta una vez, para vincular).
- Cada teléfono, además de `/pc`, se suscribe también a **`/m`**. Del tema `/m` solo le interesan los mensajes de **otros** teléfonos (`did` ≠ el propio): `pstate`, `pqueue`, `part`, la presencia (`cmd` con `c = hb | hello`) y los `pack` dirigidos a él. Todo lo demás (las órdenes de otros móviles al PC) lo ignora.
- Para dar una orden a otro teléfono se publica en **`/pc`** un `pcmd` igual que el del PC, con `to` = `did` del destino y **`from`** = `did` del emisor (el destino ignora los `pcmd` con `from` propio y los que no son para él). Mismo conjunto de comandos que §6, con el mismo anti-repetición (`n`, `ts` ±5 min).
- El destino contesta con `pack` en `/m`, copiando en **`f`** el `from` de la orden. El PC ignora los `pack` con `f` (no son suyos); un teléfono solo atiende los `pack` cuyo `f` es su `did`.
- Un teléfono que no tiene la página abierta contesta `pack {ok:false, err:"nopage"}`; si la página aún arranca, `err:"busy"`.
- Exclusividad entre N dispositivos: **flanco de subida**. Quien empieza a reproducir pausa a los demás que estén sonando (el PC pausa a todos los teléfonos; un teléfono pausa al PC y a los otros teléfonos) y cada dispositivo que está sonando y ve empezar a otro se pausa y pasa a controlarlo. Durante los 3,5 s posteriores a un cambio propio se ignoran los estados antiguos y se reevalúa al terminar.
- Presencia: un teléfono se considera en línea si se supo de él en los últimos 55 s; tras 100 s sin noticias, quien lo controla vuelve a su propio dispositivo.
