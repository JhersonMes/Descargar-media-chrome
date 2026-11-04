# Media Grabber

Extensión de Chrome (Manifest V3) que detecta video y audio en cualquier web y lo descarga. Sin límite de descargas.

## Instalar

1. Abre `chrome://extensions`
2. Activa **Modo de desarrollador** (arriba a la derecha)
3. **Cargar descomprimida** → selecciona esta carpeta
4. Fija el icono en la barra. El número en el icono indica cuánta media encontró en la pestaña.

## Cómo detecta la media

- **Red**: revisa cada respuesta que carga la pestaña (`content-type` y extensión): MP4, WebM, MOV, MKV, MP3, M4A, OGG, FLAC… y playlists HLS (`.m3u8`).
- **Página**: busca `<video>`, `<audio>`, `<source>` y metadatos `og:video` / `og:audio`, también los que aparecen después (scroll, reproductores dinámicos).
- Si no aparece nada: dale **play** al video o **recarga** la página con la extensión ya activa.

## Descarga

- Archivos directos → se descargan tal cual con el gestor de descargas de Chrome.
- Streams HLS → se elige la calidad, se bajan todos los segmentos (descifra AES-128) y se unen en un archivo `.ts` (o `.mp4` si el stream es fMP4). Los `.ts` se abren con VLC o se convierten sin pérdida con `ffmpeg -i video.ts -c copy video.mp4`.
- Se envía el `Referer` de la página, que muchos servidores exigen.

## YouTube y otros sitios (yt-dlp)

YouTube, TikTok, Instagram, X, Vimeo, Twitch… no exponen un archivo descargable, así que la extensión usa [yt-dlp](https://github.com/yt-dlp/yt-dlp) instalado en tu PC.

1. Doble clic en `native-host\install.bat` (registra el complemento; si faltan yt-dlp o ffmpeg ofrece instalarlos con winget).
2. Reinicia Chrome.
3. En un video de esos sitios, el popup muestra una tarjeta **YT-DLP** con las calidades y "Solo audio". En cualquier otro sitio usa **Buscar con yt-dlp**.

Se guarda en tu carpeta de Descargas (más la subcarpeta configurada). Sin ffmpeg solo se pueden bajar calidades que ya traen audio (en YouTube, normalmente 360p).
Para quitarlo: `powershell -File native-host\install.ps1 -Uninstall`.

## Configuración

Icono de engranaje en el popup: calidad preferida, formatos a detectar, tamaño mínimo, nombre del archivo, subcarpeta, preguntar dónde guardar y segmentos en paralelo.

## Limitaciones

- **DRM** (Netflix, Disney+, Spotify…) no funciona: el contenido está cifrado.
- **YouTube** solo funciona con el complemento yt-dlp. Si YouTube cambia algo, actualiza con `winget upgrade yt-dlp.yt-dlp`.
- **DASH** (`.mpd`) no está soportado.
- Si un stream trae el audio en una pista aparte, se guardan dos archivos (video y `(audio)`).
- Los streams HLS se unen en memoria: videos de varios GB necesitan RAM suficiente.

Descarga solo contenido que tengas derecho a guardar.
