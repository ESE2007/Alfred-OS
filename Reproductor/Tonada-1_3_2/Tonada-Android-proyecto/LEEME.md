# Tonada para Android 2.3 — port de la app del PC

Esta app **es la misma Tonada del PC** dentro de Android: lleva el mismo motor (el programa en Go, compilado para Android y empaquetado como `libtonada.so`) y la **misma interfaz web sin modificar**. Solo se le añade una hoja de estilos táctil (`app/src/main/assets/tonada-mobile.css`) y un pequeño puente (`tonada-mobile.js`); la versión del PC no cambia.

Lo que hace por ser el mismo programa: biblioteca por carpetas / álbumes / artistas / géneros / listas, colas, ecualizador, fundido cruzado, letras, editor de etiquetas, cortador de audio, estadísticas, temas, copias de seguridad, etc. — igual que en el PC.

Lo propio de Android:
- **Notificación y pantalla de bloqueo** con portada, anterior / pausa / siguiente, barra de posición y botón «Cerrar». Funcionan los botones de auriculares y el control por Bluetooth.
- **Segundo plano**: sigue sonando con la pantalla apagada o al salir de la app (servicio en primer plano, foco de audio, pausa al desconectar auriculares).
- **Botón Atrás**: cierra menús y diálogos, vuelve en la navegación, y al final manda la app al fondo.
- **Pulsación larga = clic derecho** (menús contextuales de canciones, carpetas, etc.).
- **Reproduciendo** a pantalla completa con dos páginas (desliza): reproductor | cola, letra, información, notas.
- **Menú ⋮ → «Controlar mi PC…»**: control remoto del Tonada de tu PC por internet (cifrado de extremo a extremo), con transferencia de lo que suena en ambos sentidos.

---

## 1. Compilar (una sola vez)

Necesitas **Android Studio** (gratis): https://developer.android.com/studio

1. Ábrelo y elige **Open** → esta carpeta (`android`, la que tiene `settings.gradle.kts`).
2. Espera a «Gradle sync» (primera vez: descarga Gradle 8.9 y librerías; necesita internet). Acepta «Install missing SDK package» (Android 14, API 34) si lo ofrece.
3. **Build → Build Bundle(s) / APK(s) → Build APK(s)**.
4. El archivo queda en `app/build/outputs/apk/debug/app-debug.apk`.

El motor ya viene compilado en `app/src/main/jniLibs/` (arm64, arm 32 bits, x86_64, x86). Si algún día cambias el código Go, la carpeta `engine/` contiene las fuentes y `build-engine.sh` / `build-engine.cmd` lo recompilan (necesita Go).

## 2. Instalar y primer arranque

1. Copia `app-debug.apk` al teléfono y ábrelo (permite «instalar de origen desconocido» si lo pide).
2. Al abrir: concede **música / fotos / notificaciones** y, en la pantalla que se abre, activa **«Acceso a todos los archivos»** para Tonada. Se necesita para leer tus carpetas, portadas y letras y para editar etiquetas, igual que en el PC. Sin ese permiso la biblioteca puede salir vacía.
3. En la pestaña **Carpetas** (o Ajustes) añade tu carpeta de música: el selector muestra «Almacenamiento interno» y tus tarjetas SD.

## 3. Control remoto del PC y «Reproducir en…»

**Vincular (una vez):** en el PC: Ajustes → Control remoto móvil → activar → «Mostrar código QR…». En el teléfono: menú ⋮ → **Controlar mi PC…** → escanea el QR. El QR es una llave: no lo compartas. Los dos equipos deben tener los mismos archivos (se reconocen por nombre y tamaño, o por título y artista).

**Elegir dónde suena (desde 2.1):** abajo a la derecha de la barra del reproductor hay un botón con el dispositivo activo (**Teléfono** o el nombre de tu **PC**). Tócalo y elige. La música suena en **un solo dispositivo a la vez** y continúa en el mismo segundo:

- **Suena en el PC:** la barra inferior muestra la canción y la **barra de progreso del PC** (arrástrala para adelantar o atrasar la canción del PC), con play/pausa y siguiente. Toca la barra para abrir la pantalla del PC: portada, progreso, anterior/siguiente, ±10 s, aleatorio, repetir, favorito, volumen del PC y su cola (toca una canción para saltar a ella). El teléfono queda en silencio.
- **Lo que toques en el teléfono** (una canción, un álbum, «añadir a la cola») se reproduce **en el PC** mientras el PC sea el dispositivo activo.
- La **notificación**, la pantalla de bloqueo, los botones de los auriculares y las **teclas de volumen** controlan el PC (al desenchufar los auriculares no se pausa el PC).
- **Si empieza a sonar en el PC** (alguien pulsa play allí) mientras suena el teléfono, el teléfono se pausa y el PC pasa a ser el dispositivo activo. Y si pones play en el teléfono mientras suena el PC, el PC se pausa. Gana siempre el último.
- Si el PC se cierra o pierde conexión, la app vuelve sola al teléfono (o muestra «PC sin conexión» y puedes cambiar de dispositivo con el mismo botón).
- **Varios teléfonos (desde 2.3):** si vinculas más de un teléfono al mismo PC, en «Reproducir en» de cada uno aparecen también los demás teléfonos, y puedes pasarles la música (o traerla de vuelta) igual que con el PC. No hace falta que el PC esté encendido para eso.
- **El PC también puede elegirte a ti (desde 2.2):** en la versión 1.2 del reproductor de PC el mismo botón de la barra inferior permite mandar la música **a este teléfono** (con tu cola y en el mismo segundo). Mientras el teléfono es el dispositivo, la app mantiene la conexión con el PC, no se duerme (consume algo más de batería) y las teclas de volumen y los auriculares funcionan con normalidad. No hace falta volver a vincular.
- «Administrar PC vinculado…» (al pie del selector) abre la pantalla de vinculación y la lista de la cola remota.

## 4. Si algo falla

- **Pantalla «El motor no arrancó…»**: muestra el registro; toca para reintentar. Los archivos del registro están en la carpeta interna de la app (`files/tonada/tonada.log` y `engine.out`) (con depuración USB se leen con `adb shell run-as com.tonada.mobile cat files/tonada/engine.out`).
- **Inspeccionar la interfaz**: con depuración USB, abre `chrome://inspect` en Chrome del PC y verás el WebView de Tonada.
- Error al compilar: copia el texto completo del panel «Build» y mándalo.

## 5. Límites que conviene saber

- **No se ha probado en un teléfono real** (aquí no hay Android). Lo que sí se probó: el motor con el entorno de Android (arranque, puerto, token, selector de carpetas, cierre al morir la app), la interfaz móvil en Chromium táctil, el puente de notificación/transferencias, y el cliente de control remoto contra el PC.
- El motor es un programa independiente que la app ejecuta desde su carpeta de librerías (así lo permite Android). Algunos fabricantes matan procesos en segundo plano de forma agresiva: si la música se corta, quita el ahorro de batería para Tonada.
- No incluye **ffmpeg**: lo que dependa de él (convertir formatos, algunos cortes de audio) no estará disponible.
- La interfaz es la del PC adaptada, no una réplica visual de Musicolet: widgets, Android Auto, Chromecast y el micrófono de búsqueda no se portan; el mini-reproductor flotante se oculta.
- En teléfonos con 3 GB de RAM o menos el motor usa menos memoria y la interfaz activa el **modo ligero** (sin desenfoques, sombras ni animaciones); se puede cambiar en Ajustes → Modo de rendimiento.
- El APK es de depuración y sin firmar para tiendas.

`docs/PROTOCOL.md` describe el protocolo del control remoto.

## 2.4 – nuevo diseño (estilo Musicolet)
- Barra de pestañas abajo: Cola · Reproduciendo · Carpetas · Álbumes · Artistas · Géneros · Listas · Buscar · ⋮ (las pestañas que no caben pasan al menú ⋮; se ordenan en Ajustes › Pestañas).
- «Reproduciendo» a pantalla completa con el fondo degradado de la carátula: favorito, información, añadir a lista, botón «⋯» (todas las demás opciones en una hoja ordenada), repetir, aleatorio, barra de progreso, volumen, anterior / pausa / siguiente y ecualizador.
- Toca la carátula para ver la letra (sincronizada si es .lrc); arriba: fuente de la letra, editar, seleccionar líneas, tamaño del texto y cerrar. Mantén pulsada la carátula para verla en grande.
- El selector «Reproducir en…» está arriba a la derecha de «Reproduciendo». El diseño anterior sigue disponible en Ajustes › Apariencia › Diseño de la interfaz › Clásico.

## 2.4.1 – correcciones
- **Fundido cruzado:** no funcionaba porque, al empezar el fundido, el reproductor precargaba la canción siguiente en el mismo reproductor que estaba sonando y lo pausaba. Ahora la canción que sale se mantiene sonando durante todo el fundido, la que entra empieza en silencio y se cruzan con curvas suaves. Se cambió también cuándo arranca (un poco antes del final) y el caso de saltar de pista a mano.
- **Ajustes** ya no se aprieta en el teléfono: ocupa toda la pantalla, las secciones van en una tira horizontal arriba y cada opción usa todo el ancho.
- **Control del PC:** la pantalla «Reproduciendo» del PC usa el mismo diseño que la local (degradado de la carátula, botones iguales) y ya no muestra la barra de desplazamiento lateral.

## 2.4.2
- El diseño estilo Musicolet es solo para el teléfono. La versión de PC vuelve a su interfaz de siempre (barra lateral, «Reproduciendo» con cola a la derecha, pestañas y clic en la carátula como antes). En Ajustes › Apariencia › Diseño de la interfaz, «Automático» usa Musicolet en el teléfono y el clásico en el PC; también se puede forzar cualquiera de los dos.
