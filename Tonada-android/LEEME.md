# Tonada para Android — port de la app del PC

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

## 3. Control remoto del PC

En el PC: Ajustes → Control remoto móvil → activar → «Mostrar código QR…». En el teléfono: menú ⋮ → **Controlar mi PC…** → escanea el QR. Ahí controlas el PC (pausa, siguiente, posición, volumen, cola) y usas «Seguir en el PC lo que suena aquí» / «Traer al teléfono lo que suena en el PC». Los dos equipos deben tener los mismos archivos (se reconocen por nombre y tamaño, o por título y artista). El QR es una llave: no lo compartas.

## 4. Si algo falla

- **Pantalla «El motor no arrancó…»**: muestra el registro; toca para reintentar. Los archivos del registro están en la carpeta interna de la app (`files/tonada/tonada.log` y `engine.out`) (con depuración USB se leen con `adb shell run-as com.tonada.mobile cat files/tonada/engine.out`).
- **Inspeccionar la interfaz**: con depuración USB, abre `chrome://inspect` en Chrome del PC y verás el WebView de Tonada.
- Error al compilar: copia el texto completo del panel «Build» y mándalo.

## 5. Límites que conviene saber

- **No se ha probado en un teléfono real** (aquí no hay Android). Lo que sí se probó: el motor con el entorno de Android (arranque, puerto, token, selector de carpetas, cierre al morir la app), la interfaz móvil en Chromium táctil, el puente de notificación/transferencias, y el cliente de control remoto contra el PC.
- El motor es un programa independiente que la app ejecuta desde su carpeta de librerías (así lo permite Android). Algunos fabricantes matan procesos en segundo plano de forma agresiva: si la música se corta, quita el ahorro de batería para Tonada.
- No incluye **ffmpeg**: lo que dependa de él (convertir formatos, algunos cortes de audio) no estará disponible.
- La interfaz es la del PC adaptada, no una réplica visual de Musicolet: widgets, Android Auto, Chromecast y el micrófono de búsqueda no se portan; el mini-reproductor flotante se oculta.
- El APK es de depuración y sin firmar para tiendas.

`docs/PROTOCOL.md` describe el protocolo del control remoto.
