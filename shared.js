// Utilidades compartidas entre background, popup, opciones y offscreen.

export const DEFAULTS = {
  quality: 'highest',        // highest | lowest | 1080 | 720 | 480 | 360
  types: { video: true, audio: true, stream: true },
  minSizeKB: 300,            // oculta archivos más pequeños (anuncios, previews)
  saveAs: false,             // preguntar dónde guardar
  subfolder: '',             // subcarpeta dentro de Descargas
  naming: 'title',           // title | original
  concurrency: 6,            // segmentos HLS en paralelo
  ytFormat: 'mp4',           // contenedor de video con yt-dlp: mp4 | mkv | webm
  ytAudio: 'mp3',            // formato de "Solo audio" con yt-dlp: mp3 | m4a | opus
  remuxTs: true,             // convertir los .ts de HLS a .mp4 con ffmpeg (complemento)
};

export const NATIVE_HOST = 'com.mediagrabber.ytdlp';

// Sitios donde se consulta yt-dlp automáticamente al abrir el popup (en el resto, con un botón).
const YTDLP_SITES = /(^|\.)(youtube\.com|youtu\.be|vimeo\.com|tiktok\.com|twitter\.com|x\.com|instagram\.com|facebook\.com|twitch\.tv|dailymotion\.com|reddit\.com|soundcloud\.com|bilibili\.com|bsky\.app)$/;
export function isYtdlpSite(url) {
  try { return YTDLP_SITES.test(new URL(url).hostname); } catch { return false; }
}

export async function getSettings() {
  const { settings = {} } = await chrome.storage.sync.get('settings');
  return { ...DEFAULTS, ...settings, types: { ...DEFAULTS.types, ...settings.types } };
}

const VIDEO_EXT = ['mp4', 'webm', 'mov', 'mkv', 'm4v', 'ogv', 'flv', 'avi', '3gp'];
const AUDIO_EXT = ['mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'flac', 'weba'];
const SEGMENT_EXT = ['ts', 'm4s', 'm4f', 'cmfv', 'cmfa'];
const CT_EXT = {
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/x-matroska': 'mkv',
  'video/ogg': 'ogv', 'video/x-flv': 'flv', 'video/3gpp': '3gp', 'video/x-msvideo': 'avi',
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/ogg': 'ogg',
  'audio/webm': 'weba', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/flac': 'flac', 'audio/opus': 'opus',
};

export function urlExt(url) {
  try {
    return new URL(url).pathname.toLowerCase().match(/\.([a-z0-9]{2,5})$/)?.[1] || '';
  } catch { return ''; }
}

// Decide si una URL/content-type es media descargable. Devuelve {kind, ext} o null.
export function classify(url, contentType = '') {
  const ct = contentType.split(';')[0].trim().toLowerCase();
  const ext = urlExt(url);
  if (ct.includes('mpegurl') || ext === 'm3u8') return { kind: 'hls', ext: 'm3u8' };
  // Segmentos sueltos de un stream: se descargan desde su playlist, no por separado.
  if (SEGMENT_EXT.includes(ext) || ct === 'video/mp2t' || ct === 'video/iso.segment') return null;
  if (ct.startsWith('video/')) return { kind: 'video', ext: CT_EXT[ct] || (VIDEO_EXT.includes(ext) ? ext : 'mp4') };
  if (ct.startsWith('audio/')) return { kind: 'audio', ext: CT_EXT[ct] || (AUDIO_EXT.includes(ext) ? ext : 'mp3') };
  if (!ct || ct === 'application/octet-stream' || ct === 'binary/octet-stream') {
    if (VIDEO_EXT.includes(ext)) return { kind: 'video', ext };
    if (AUDIO_EXT.includes(ext)) return { kind: 'audio', ext };
  }
  return null;
}

// Aplica los filtros de la configuración (tipos y tamaño mínimo).
export function filterItems(items, s) {
  return items.filter(i => {
    const type = i.kind === 'hls' ? 'stream' : i.kind;
    if (!s.types[type]) return false;
    if (i.kind !== 'hls' && i.size && i.size < s.minSizeKB * 1024) return false;
    return true;
  });
}

export function sanitize(name) {
  return (name || '')
    .replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 150)
    .replace(/[\s,.;:-]+$/, '') || 'media';
}

export function fileNameFromUrl(url) {
  try {
    const last = new URL(url).pathname.split('/').filter(Boolean).pop() || '';
    return decodeURIComponent(last).replace(/\.[a-z0-9]{2,5}$/i, '');
  } catch { return ''; }
}

export function formatBytes(n) {
  if (!n) return '';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i > 1 ? 1 : 0)} ${u[i]}`;
}
