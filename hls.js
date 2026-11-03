// Parser mínimo de playlists HLS (m3u8).

export function attrs(s) {
  const o = {};
  for (const m of s.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) o[m[1]] = m[2].replace(/^"|"$/g, '');
  return o;
}

const lines = text => text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

// Playlist maestra -> lista de calidades (de mayor a menor). null si no es maestra.
export function parseMaster(text, base) {
  if (!text.includes('#EXT-X-STREAM-INF')) return null;
  const ls = lines(text);
  const audio = {};
  for (const l of ls) {
    if (!l.startsWith('#EXT-X-MEDIA:')) continue;
    const a = attrs(l.slice(13));
    if (a.TYPE === 'AUDIO' && a.URI && (!audio[a['GROUP-ID']] || a.DEFAULT === 'YES')) {
      audio[a['GROUP-ID']] = new URL(a.URI, base).href;
    }
  }
  const seen = new Set();
  const variants = [];
  ls.forEach((l, i) => {
    if (!l.startsWith('#EXT-X-STREAM-INF:')) return;
    const uri = ls.slice(i + 1).find(x => !x.startsWith('#'));
    if (!uri) return;
    const url = new URL(uri, base).href;
    if (seen.has(url)) return;
    seen.add(url);
    const a = attrs(l.slice(18));
    const height = +(a.RESOLUTION || '').split('x')[1] || 0;
    const bandwidth = +(a['AVERAGE-BANDWIDTH'] || a.BANDWIDTH) || 0;
    variants.push({
      url, height, bandwidth,
      audioUrl: a.AUDIO ? audio[a.AUDIO] : undefined,
      label: height ? `${height}p` : `${Math.round(bandwidth / 1000)}k`,
    });
  });
  return variants.sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
}

// Elige una calidad según la preferencia: highest | lowest | 1080 | 720 | ...
export function pickVariant(variants, pref) {
  if (!variants.length) return null;
  if (pref === 'lowest') return variants[variants.length - 1];
  const target = +pref;
  if (target) return variants.find(v => v.height && v.height <= target) || variants[variants.length - 1];
  return variants[0];
}

const parseRange = (s, prevEnd) => {
  const [len, off] = s.split('@');
  const start = off !== undefined ? +off : prevEnd;
  return [start, start + +len - 1];
};

// Playlist de medios -> segmentos {uri, range?, key?, iv?, isInit?} y duración total.
export function parseMedia(text, base) {
  const ls = lines(text);
  const segments = [];
  let seq = 0, key = null, map = null, range = null, duration = 0;
  const lastEnd = {};
  for (const l of ls) {
    if (l.startsWith('#EXT-X-MEDIA-SEQUENCE:')) seq = +l.slice(22) || 0;
    else if (l.startsWith('#EXTINF:')) duration += parseFloat(l.slice(8)) || 0;
    else if (l.startsWith('#EXT-X-KEY:')) {
      const a = attrs(l.slice(11));
      if (a.METHOD === 'NONE') key = null;
      else if (a.METHOD === 'AES-128') key = { uri: new URL(a.URI, base).href, iv: a.IV };
      else throw new Error(`Cifrado ${a.METHOD} no soportado (probablemente DRM)`);
    } else if (l.startsWith('#EXT-X-MAP:')) {
      const a = attrs(l.slice(11));
      const uri = new URL(a.URI, base).href;
      const r = a.BYTERANGE ? parseRange(a.BYTERANGE, 0) : null;
      const id = uri + (r ? r.join('-') : '');
      if (id !== map) {
        map = id;
        segments.push({ uri, range: r, isInit: true });
      }
    } else if (l.startsWith('#EXT-X-BYTERANGE:')) {
      range = l.slice(17);
    } else if (!l.startsWith('#')) {
      const uri = new URL(l, base).href;
      const seg = { uri };
      if (range) {
        seg.range = parseRange(range, lastEnd[uri] ?? 0);
        lastEnd[uri] = seg.range[1] + 1;
        range = null;
      }
      if (key) seg.key = { uri: key.uri, iv: key.iv || seq.toString(16).padStart(32, '0') };
      segments.push(seg);
      seq++;
    }
  }
  return { segments, duration };
}
