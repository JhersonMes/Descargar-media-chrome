import { getSettings, DEFAULTS, NATIVE_HOST } from './shared.js';

const $ = id => document.getElementById(id);
const s = await getSettings();

$('ytFormat').value = s.ytFormat;
$('ytAudio').value = s.ytAudio;
$('remuxTs').checked = s.remuxTs;
chrome.runtime.sendNativeMessage(NATIVE_HOST, { cmd: 'ping' }).then(r => {
  if (!r.ok) throw new Error(r.error);
  $('yt-status').textContent = `yt-dlp ${r.version} · ffmpeg ${r.ffmpeg ? 'encontrado' : 'no encontrado (winget install Gyan.FFmpeg)'}`;
}).catch(e => {
  $('yt-status').textContent = /not found|forbidden/i.test(e.message) ? 'Complemento no instalado' : e.message;
  $('yt-help').hidden = false;
});

$('quality').value = s.quality;
$('naming').value = s.naming;
$('subfolder').value = s.subfolder;
$('minSizeKB').value = s.minSizeKB;
$('concurrency').value = s.concurrency;
$('saveAs').checked = s.saveAs;
for (const t of ['video', 'audio', 'stream']) $('t-' + t).checked = s.types[t];

let timer;
async function save() {
  const num = (id, min, max, def) => {
    const n = parseInt($(id).value, 10);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
  };
  await chrome.storage.sync.set({
    settings: {
      quality: $('quality').value,
      naming: $('naming').value,
      subfolder: $('subfolder').value.trim(),
      minSizeKB: num('minSizeKB', 0, 1e6, DEFAULTS.minSizeKB),
      concurrency: num('concurrency', 1, 16, DEFAULTS.concurrency),
      saveAs: $('saveAs').checked,
      ytFormat: $('ytFormat').value,
      ytAudio: $('ytAudio').value,
      remuxTs: $('remuxTs').checked,
      types: { video: $('t-video').checked, audio: $('t-audio').checked, stream: $('t-stream').checked },
    },
  });
  $('saved').classList.add('show');
  clearTimeout(timer);
  timer = setTimeout(() => $('saved').classList.remove('show'), 1200);
}

document.querySelectorAll('select, input').forEach(el => el.addEventListener('change', save));
