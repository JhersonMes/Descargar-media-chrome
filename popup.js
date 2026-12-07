import { getSettings, filterItems, formatBytes, fileNameFromUrl, isYtdlpSite, NATIVE_HOST } from './shared.js';
import { parseMaster, parseMedia, pickVariant } from './hls.js';

const $ = s => document.querySelector(s);
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const settings = await getSettings();
const cards = new Map(); // itemId -> elemento
const ytCards = new Map();

const updateEmpty = () => { $('#empty').hidden = cards.size > 0 || ytCards.size > 0; };

$('#settings').onclick = () => chrome.runtime.openOptionsPage();
$('#reload').onclick = () => { chrome.tabs.reload(tab.id); window.close(); };
$('#clear').onclick = async () => {
  await chrome.runtime.sendMessage({ type: 'clear', tabId: tab.id });
  render([]);
};

const duration = s => {
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};

// Para cada playlist HLS: leer calidades/duración y ocultar las sub-playlists de una maestra.
async function inspectHls(items) {
  const hidden = new Set();
  await Promise.all(items.filter(i => i.kind === 'hls').map(async item => {
    try {
      const res = await fetch(item.url, { credentials: 'include', signal: AbortSignal.timeout(6000) });
      const text = await res.text();
      const variants = parseMaster(text, item.url);
      if (variants) {
        item.variants = variants;
        variants.forEach(v => { hidden.add(v.url); v.audioUrl && hidden.add(v.audioUrl); });
      } else {
        item.duration = parseMedia(text, item.url).duration;
      }
    } catch (e) {
      item.inspectError = e.message;
    }
  }));
  return items.filter(i => !hidden.has(i.url));
}

function render(items) {
  const list = $('#list');
  list.replaceChildren();
  cards.clear();
  $('#count').textContent = items.length ? ` · ${items.length}` : '';
  updateEmpty();
  for (const item of items) {
    const el = $('#tpl').content.firstElementChild.cloneNode(true);
    const thumb = el.querySelector('.thumb');
    thumb.textContent = item.kind === 'hls' ? 'HLS' : item.ext;
    thumb.classList.toggle('hls', item.kind === 'hls');
    if (item.poster) { thumb.style.backgroundImage = `url(${JSON.stringify(item.poster)})`; thumb.textContent = ''; }

    let host = '';
    try { host = new URL(item.url).hostname.replace(/^www\./, ''); } catch {}
    // Las playlists se llaman "playlist", "index", "master"…: mejor el título de la página.
    el.querySelector('.name').textContent =
      (item.kind === 'hls' && tab.title) || fileNameFromUrl(item.url) || host || item.url;
    el.querySelector('.name').title = item.url;

    const meta = [item.kind === 'audio' ? 'Audio' : item.kind === 'hls' ? 'Stream' : 'Video'];
    if (item.size) meta.push(formatBytes(item.size));
    if (item.duration) meta.push(duration(item.duration));
    if (item.variants?.some(v => v.audioUrl)) meta.push('audio aparte');
    meta.push(host);
    const metaEl = el.querySelector('.meta');
    metaEl.textContent = meta.filter(Boolean).join(' · ');
    metaEl.dataset.text = metaEl.textContent;

    let select;
    if (item.variants?.length > 1) {
      select = document.createElement('select');
      item.variants.forEach((v, i) => select.add(new Option(v.label, i)));
      select.value = item.variants.indexOf(pickVariant(item.variants, settings.quality));
      el.querySelector('.info').after(select);
    }

    el.querySelector('.copy').onclick = async e => {
      await navigator.clipboard.writeText(item.url);
      flash(e.currentTarget);
    };
    el.querySelector('.dl').onclick = async e => {
      const btn = e.currentTarget;
      btn.disabled = true;
      const variant = item.variants ? item.variants[select ? +select.value : 0] : undefined;
      const res = await chrome.runtime.sendMessage({ type: 'download', tabId: tab.id, item, variant });
      if (res?.error) setStatus(el, res.error, true);
      else if (item.kind !== 'hls') { flash(btn); setTimeout(() => { btn.disabled = false; }, 800); }
    };

    cards.set(item.id, el);
    list.append(el);
  }
  updateEmpty();
}

// ---------- yt-dlp (YouTube y otros sitios que no exponen el archivo) ----------

async function ytdlpLookup() {
  if (!/^https?:/.test(tab.url || '')) return;
  const itemId = 'ytdlp:' + tab.url;
  if (ytCards.has(itemId)) return;
  const el = $('#tpl').content.firstElementChild.cloneNode(true);
  el.querySelector('.thumb').textContent = 'YT-DLP';
  el.querySelector('.name').textContent = tab.title || tab.url;
  setStatus(el, 'Consultando yt-dlp…');
  el.querySelector('.copy').remove();
  const btn = el.querySelector('.dl');
  btn.disabled = true;
  ytCards.set(itemId, el);
  $('#ytdlp').append(el);
  updateEmpty();

  // La consulta tarda unos segundos: se guarda por URL durante la sesión.
  const cacheKey = 'ytinfo_' + tab.url;
  let info = (await chrome.storage.session.get(cacheKey))[cacheKey];
  if (!info) {
    try {
      info = await chrome.runtime.sendNativeMessage(NATIVE_HOST, { cmd: 'info', url: tab.url });
    } catch (e) {
      info = { ok: false, missing: /not found|forbidden/i.test(e.message), error: e.message };
    }
    if (info.ok) chrome.storage.session.set({ [cacheKey]: info });
  }

  const meta = el.querySelector('.meta');
  if (!info.ok) {
    if (info.missing) {
      meta.textContent = 'Falta el complemento yt-dlp. ';
      const a = document.createElement('a');
      a.textContent = 'Cómo instalarlo';
      a.onclick = () => chrome.runtime.openOptionsPage();
      meta.append(a);
    } else {
      setStatus(el, 'yt-dlp: ' + info.error, true);
      el.querySelector('.meta').title = info.error;
    }
    return;
  }

  const thumb = el.querySelector('.thumb');
  if (info.thumbnail) { thumb.style.backgroundImage = `url(${JSON.stringify(info.thumbnail)})`; thumb.textContent = ''; }
  el.querySelector('.name').textContent = info.title || tab.title;
  el.querySelector('.name').title = info.title || '';
  const parts = [info.site, info.duration && duration(info.duration), !info.ffmpeg && 'sin ffmpeg: calidad limitada'];
  meta.textContent = parts.filter(Boolean).join(' · ');

  const select = document.createElement('select');
  const heights = info.heights || [];
  heights.forEach(h => select.add(new Option(`${h}p`, h)));
  select.add(new Option(`Audio (${settings.ytAudio})`, 'audio'));
  const target = +settings.quality;
  select.value = settings.quality === 'lowest' ? String(heights.at(-1) ?? 'audio')
    : target ? String(heights.find(h => h <= target) ?? heights.at(-1) ?? 'audio')
    : String(heights[0] ?? 'audio');
  el.querySelector('.info').after(select);

  btn.disabled = false;
  btn.onclick = async () => {
    btn.disabled = true;
    await chrome.runtime.sendMessage({ type: 'ytdlp-download', tabId: tab.id, itemId, url: tab.url, quality: select.value });
  };
  applyJobs((await chrome.storage.session.get('jobs')).jobs || {});
}

$('#yt-search').onclick = ytdlpLookup;

function flash(btn) {
  const old = btn.innerHTML;
  btn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 12l5 5L19 7"/></svg>';
  setTimeout(() => { btn.innerHTML = old; }, 900);
}

function setStatus(el, text, error = false) {
  const meta = el.querySelector('.meta');
  meta.textContent = text;
  meta.classList.toggle('err', error);
}

function applyJobs(jobs) {
  for (const job of Object.values(jobs)) {
    const el = job.tabId === tab.id && (cards.get(job.itemId) || ytCards.get(job.itemId));
    if (!el) continue;
    const bar = el.querySelector('.bar');
    const btn = el.querySelector('.dl');
    const pct = job.total ? Math.floor((job.done / job.total) * 100) : 0;
    if (job.state === 'running') {
      btn.disabled = true;
      bar.style.width = pct + '%';
      setStatus(el, job.text || (job.total ? `Descargando segmentos… ${pct}%` : 'Preparando…'));
    } else if (job.state === 'done') {
      btn.disabled = false;
      el.classList.add('done');
      bar.style.width = '100%';
      setStatus(el, job.file ? 'Guardado: ' + job.file.split(/[\\/]/).pop() : 'Guardado en Descargas');
    } else if (job.state === 'error') {
      btn.disabled = false;
      bar.style.width = '0';
      setStatus(el, 'Error: ' + job.error, true);
    }
  }
}

const raw = (await chrome.runtime.sendMessage({ type: 'get-media', tabId: tab.id })) || [];
const items = await inspectHls(filterItems(raw, settings).sort((a, b) =>
  (b.kind === 'hls') - (a.kind === 'hls') || (b.size || 0) - (a.size || 0)));
render(items);
if (isYtdlpSite(tab.url)) ytdlpLookup();

const { jobs = {} } = await chrome.storage.session.get('jobs');
applyJobs(jobs);
chrome.storage.onChanged.addListener((c, area) => {
  if (area === 'session' && c.jobs) applyJobs(c.jobs.newValue || {});
});
