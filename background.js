import { getSettings, classify, filterItems, sanitize, fileNameFromUrl, urlExt, NATIVE_HOST } from './shared.js';

const MAX_ITEMS = 300;
const media = new Map();        // tabId -> [items]
const blobByDownload = new Map(); // downloadId -> blob URL (para liberarlo al terminar)
let jobs = {};
let settings;

// El service worker puede reiniciarse: recuperamos el estado desde storage.session.
const ready = (async () => {
  settings = await getSettings();
  const all = await chrome.storage.session.get(null);
  for (const [k, v] of Object.entries(all)) if (k.startsWith('tab_')) media.set(+k.slice(4), v);
  jobs = all.jobs || {};
})();

chrome.storage.onChanged.addListener(async (c, area) => {
  if (area !== 'sync' || !c.settings) return;
  settings = await getSettings();
  for (const tabId of media.keys()) updateBadge(tabId);
});

chrome.action.setBadgeBackgroundColor({ color: '#2563eb' });
chrome.action.setBadgeTextColor?.({ color: '#ffffff' });

// ---------- Detección ----------

async function addMedia(tabId, item) {
  await ready;
  const list = media.get(tabId) || [];
  const existing = list.find(i => i.url === item.url);
  if (existing) {
    if (item.size > (existing.size || 0)) existing.size = item.size;
    if (item.poster && !existing.poster) existing.poster = item.poster;
  } else {
    list.push({ ...item, id: crypto.randomUUID(), time: Date.now() });
    if (list.length > MAX_ITEMS) list.shift();
  }
  media.set(tabId, list);
  chrome.storage.session.set({ [`tab_${tabId}`]: list });
  updateBadge(tabId);
}

async function clearTab(tabId) {
  await ready;
  media.delete(tabId);
  chrome.storage.session.remove(`tab_${tabId}`);
  updateBadge(tabId);
}

function updateBadge(tabId) {
  const n = filterItems(media.get(tabId) || [], settings).length;
  chrome.action.setBadgeText({ tabId, text: n ? String(n) : '' }).catch(() => {});
}

// Cualquier respuesta de red que sea video/audio/playlist.
chrome.webRequest.onHeadersReceived.addListener(d => {
  if (d.tabId < 0 || d.statusCode >= 400) return;
  const h = {};
  for (const x of d.responseHeaders || []) h[x.name.toLowerCase()] = x.value;
  const c = classify(d.url, h['content-type']);
  if (!c) return;
  let size = +h['content-length'] || 0;
  const total = (h['content-range'] || '').split('/')[1];
  if (total && total !== '*') size = +total;
  addMedia(d.tabId, { url: d.url, kind: c.kind, ext: c.ext, size });
}, { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'object', 'other'] }, ['responseHeaders']);

// Nueva página en la pestaña: se limpia la lista.
chrome.webRequest.onBeforeRequest.addListener(
  d => { if (d.tabId >= 0) clearTab(d.tabId); },
  { urls: ['<all_urls>'], types: ['main_frame'] },
);
chrome.tabs.onRemoved.addListener(clearTab);

// ---------- Mensajes ----------

chrome.runtime.onMessage.addListener((msg, sender, send) => {
  if (msg.target === 'offscreen') return;
  switch (msg.type) {
    case 'dom-media':
      if (sender.tab) for (const it of msg.items) {
        const c = classify(it.url, it.type) ||
          (it.tag === 'video' || it.tag === 'audio'
            ? { kind: it.tag, ext: urlExt(it.url) || (it.tag === 'audio' ? 'mp3' : 'mp4') }
            : null);
        if (c) addMedia(sender.tab.id, { url: it.url, kind: c.kind, ext: c.ext, size: 0, poster: it.poster });
      }
      break;
    case 'get-media':
      ready.then(() => send(media.get(msg.tabId) || []));
      return true;
    case 'clear':
      clearTab(msg.tabId).then(() => send(true));
      return true;
    case 'download':
      startDownload(msg).then(send, e => send({ error: e.message }));
      return true;
    case 'ytdlp-download':
      ytdlpDownload(msg).then(send);
      return true;
    case 'job-progress':
      setJob(msg.jobId, { done: msg.done, total: msg.total });
      break;
    case 'hls-ready':
      finishHls(msg);
      break;
    case 'hls-error':
      setJob(msg.jobId, { state: 'error', error: msg.error });
      break;
  }
});

// ---------- Descargas ----------

// Muchos servidores exigen el Referer de la página: lo añadimos a las peticiones de la extensión.
async function setReferer(pageUrl) {
  if (!/^https?:/.test(pageUrl || '')) return;
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [1],
    addRules: [{
      id: 1,
      priority: 1,
      action: { type: 'modifyHeaders', requestHeaders: [{ header: 'referer', operation: 'set', value: pageUrl }] },
      condition: { tabIds: [chrome.tabs.TAB_ID_NONE] },
    }],
  });
}

function buildPath(base, ext) {
  const folder = settings.subfolder.split(/[\\/]/).filter(p => p.trim()).map(sanitize).join('/');
  return (folder ? folder + '/' : '') + sanitize(base) + '.' + ext;
}

async function startDownload({ tabId, item, variant }) {
  await ready;
  settings = await getSettings();
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  await setReferer(tab?.url);
  const base = settings.naming === 'original'
    ? fileNameFromUrl(item.url) || tab?.title
    : tab?.title || fileNameFromUrl(item.url);

  if (item.kind !== 'hls') {
    const id = await chrome.downloads.download({
      url: item.url, filename: buildPath(base, item.ext), saveAs: settings.saveAs, conflictAction: 'uniquify',
    });
    return { ok: true, downloadId: id };
  }

  const jobId = crypto.randomUUID();
  setJob(jobId, {
    tabId, itemId: item.id, state: 'running', done: 0, total: 0,
    base: variant ? `${base} ${variant.label}` : base,
  });
  await ensureOffscreen();
  chrome.runtime.sendMessage({
    target: 'offscreen', type: 'hls',
    job: {
      jobId, url: variant?.url || item.url, audioUrl: variant?.audioUrl,
      quality: settings.quality, concurrency: settings.concurrency,
    },
  });
  return { ok: true, jobId };
}

async function finishHls({ jobId, files }) {
  await ready;
  const job = jobs[jobId];
  let pending = 0;
  for (const f of files) {
    const id = await chrome.downloads.download({
      url: f.blobUrl, filename: buildPath((job?.base || 'stream') + f.suffix, f.ext),
      saveAs: settings.saveAs, conflictAction: 'uniquify',
    }).catch(() => null);
    if (!id) { revoke(f.blobUrl); continue; }
    const remuxExt = settings.remuxTs && f.ext === 'ts' ? (f.suffix ? 'm4a' : 'mp4') : null;
    blobByDownload.set(id, { blobUrl: f.blobUrl, jobId, remuxExt });
    pending++;
  }
  setJob(jobId, pending ? { pending, text: 'Guardando…' } : { state: 'error', error: 'No se pudo guardar el archivo' });
}

// Al terminar de guardarse un .ts, el complemento lo pasa a .mp4 con ffmpeg (sin recodificar).
async function afterSaved(downloadId, { jobId, remuxExt }) {
  let file;
  if (remuxExt) {
    const [d] = await chrome.downloads.search({ id: downloadId });
    setJob(jobId, { text: 'Convirtiendo a MP4…' });
    const res = await chrome.runtime.sendNativeMessage(NATIVE_HOST, { cmd: 'remux', path: d.filename, ext: remuxExt })
      .catch(e => ({ ok: false, error: e.message }));
    if (res.ok) {
      file = res.file;
      chrome.downloads.erase({ id: downloadId }); // la entrada .ts ya no existe
    } else {
      file = d.filename; // sin complemento/ffmpeg se queda como .ts
    }
  }
  const pending = (jobs[jobId]?.pending || 1) - 1;
  setJob(jobId, pending ? { pending, file } : { state: 'done', pending, file: file || jobs[jobId]?.file });
}

// yt-dlp corre en el complemento nativo; el puerto abierto mantiene vivo el service worker.
async function ytdlpDownload({ tabId, itemId, url, quality }) {
  await ready;
  settings = await getSettings();
  const jobId = crypto.randomUUID();
  setJob(jobId, { tabId, itemId, state: 'running', done: 0, total: 100, text: 'Iniciando yt-dlp…' });
  const port = chrome.runtime.connectNative(NATIVE_HOST);
  port.onMessage.addListener(m => {
    if (m.type === 'progress') {
      setJob(jobId, { done: m.percent, text: `Descargando… ${m.percent}%${m.speed ? ' · ' + m.speed : ''}` });
    } else if (m.type === 'processing') {
      setJob(jobId, { text: 'Procesando…' });
    } else if (m.type === 'done') {
      setJob(jobId, { state: 'done', done: 100, file: m.file });
    } else if (m.type === 'error') {
      setJob(jobId, { state: 'error', error: m.error });
    }
  });
  port.onDisconnect.addListener(() => {
    if (jobs[jobId]?.state === 'running') {
      setJob(jobId, { state: 'error', error: chrome.runtime.lastError?.message || 'El complemento se cerró' });
    }
  });
  port.postMessage({
    cmd: 'download', url, quality,
    format: quality === 'audio' ? settings.ytAudio : settings.ytFormat,
    subfolder: settings.subfolder,
  });
  return { ok: true, jobId };
}

chrome.downloads.onChanged.addListener(d => {
  const state = d.state?.current;
  if (!blobByDownload.has(d.id) || (state !== 'complete' && state !== 'interrupted')) return;
  const entry = blobByDownload.get(d.id);
  revoke(entry.blobUrl);
  blobByDownload.delete(d.id);
  if (state === 'complete') afterSaved(d.id, entry);
  else setJob(entry.jobId, { state: 'error', error: 'Descarga cancelada' });
});

function revoke(url) {
  chrome.runtime.sendMessage({ target: 'offscreen', type: 'revoke', url }).catch(() => {});
}

function setJob(jobId, patch) {
  jobs[jobId] = { ...jobs[jobId], ...patch };
  // Los trabajos terminados hace tiempo no hacen falta.
  const keys = Object.keys(jobs);
  if (keys.length > 50) delete jobs[keys[0]];
  chrome.storage.session.set({ jobs });
}

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['BLOBS'],
    justification: 'Unir los segmentos de un stream HLS en un solo archivo',
  }).catch(() => {});
}
