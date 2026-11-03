// Documento oculto: descarga los segmentos de un stream HLS y los une en un archivo.
import { parseMaster, parseMedia, pickVariant } from './hls.js';
import { urlExt } from './shared.js';

chrome.runtime.onMessage.addListener(msg => {
  if (msg.target !== 'offscreen') return;
  if (msg.type === 'hls') run(msg.job);
  if (msg.type === 'revoke') URL.revokeObjectURL(msg.url);
});

async function request(url, range) {
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(url, {
        credentials: 'include',
        headers: range ? { Range: `bytes=${range[0]}-${range[1]}` } : {},
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res;
    } catch (e) {
      lastErr = e;
      await new Promise(r => setTimeout(r, 500 * (attempt + 1)));
    }
  }
  throw lastErr;
}

const keys = new Map();
function getKey(uri) {
  if (!keys.has(uri)) {
    keys.set(uri, request(uri)
      .then(r => r.arrayBuffer())
      .then(raw => crypto.subtle.importKey('raw', raw, 'AES-CBC', false, ['decrypt'])));
  }
  return keys.get(uri);
}

function hexToBytes(hex) {
  hex = hex.replace(/^0x/i, '').padStart(32, '0');
  return new Uint8Array(hex.match(/../g).map(b => parseInt(b, 16)));
}

// Ejecuta fn sobre cada elemento con un máximo de `limit` a la vez, manteniendo el orden.
async function pool(list, limit, fn) {
  const out = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await fn(list[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return out;
}

async function loadPlaylist(url, quality) {
  let text = await (await request(url)).text();
  const variants = parseMaster(text, url);
  let audioUrl;
  if (variants) {
    const v = pickVariant(variants, quality);
    if (!v) throw new Error('Playlist vacía');
    url = v.url;
    audioUrl = v.audioUrl;
    text = await (await request(url)).text();
  }
  return { ...parseMedia(text, url), audioUrl };
}

async function run(job) {
  const { jobId } = job;
  try {
    const video = await loadPlaylist(job.url, job.quality);
    const tracks = [{ suffix: '', pl: video }];
    const audioUrl = job.audioUrl || video.audioUrl;
    if (audioUrl) tracks.push({ suffix: ' (audio)', pl: await loadPlaylist(audioUrl, job.quality) });

    const total = tracks.reduce((n, t) => n + t.pl.segments.length, 0);
    if (!total) throw new Error('No hay segmentos');
    let done = 0, last = 0;
    const report = force => {
      const now = Date.now();
      if (!force && now - last < 300) return;
      last = now;
      chrome.runtime.sendMessage({ type: 'job-progress', jobId, done, total }).catch(() => {});
    };
    report(true);

    const files = [];
    for (const t of tracks) {
      const segs = t.pl.segments;
      const parts = await pool(segs, job.concurrency || 6, async seg => {
        let data = await (await request(seg.uri, seg.range)).arrayBuffer();
        if (seg.key) {
          const key = await getKey(seg.key.uri);
          data = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: hexToBytes(seg.key.iv) }, key, data);
        }
        done++;
        report();
        return data;
      });
      const fmp4 = segs.some(s => s.isInit);
      const segExt = urlExt(segs.find(s => !s.isInit)?.uri || '');
      const ext = fmp4 ? (t.suffix ? 'm4a' : 'mp4') : ['aac', 'mp3', 'ac3', 'ec3'].includes(segExt) ? segExt : 'ts';
      const type = fmp4 ? 'video/mp4' : ext === 'ts' ? 'video/mp2t' : 'audio/' + ext;
      files.push({ blobUrl: URL.createObjectURL(new Blob(parts, { type })), ext, suffix: t.suffix });
    }
    report(true);
    chrome.runtime.sendMessage({ type: 'hls-ready', jobId, files });
  } catch (e) {
    chrome.runtime.sendMessage({ type: 'hls-error', jobId, error: e.message || String(e) });
  }
}
