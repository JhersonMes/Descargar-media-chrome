// Busca <video>, <audio>, <source> y metadatos og:video/og:audio en la página.
(() => {
  const seen = new Set();

  function scan() {
    const out = [];
    const push = (url, tag, poster = '', type = '') => {
      if (!url || !/^https?:/i.test(url) || seen.has(url)) return;
      seen.add(url);
      out.push({ url, tag, poster, type });
    };
    document.querySelectorAll('video, audio').forEach(el => {
      const tag = el.tagName.toLowerCase();
      push(el.currentSrc || el.src, tag, el.poster);
      el.querySelectorAll('source').forEach(s => push(s.src, tag, el.poster, s.type));
    });
    document.querySelectorAll(
      'meta[property="og:video"], meta[property="og:video:url"], meta[property="og:video:secure_url"], meta[property="og:audio"]',
    ).forEach(m => push(m.content, 'meta'));
    scrape(push);
    if (!out.length) return;
    try {
      chrome.runtime.sendMessage({ type: 'dom-media', items: out }).catch(() => {});
    } catch { /* extensión recargada: contexto invalidado */ }
  }

  // Enlaces escritos en el código: configs de reproductores en <script> (JSON), data-*, href.
  const MEDIA_RE = /https?:(?:\\?\/){2}[^\s"'<>`]+?\.(?:mp4|webm|m4v|mov|mkv|m3u8|mp3|m4a|ogg|opus|flac|wav)(?:\?[^\s"'<>`]*)?(?=[\s"'<>`,)\]}]|$)/gi;
  const unescape = s => s.replace(/\\\//g, '/').replace(/\\u0026/gi, '&').replace(/&amp;/g, '&');
  let lastScrape = 0;

  function scrape(push) {
    if (Date.now() - lastScrape < 3000) return;
    lastScrape = Date.now();
    const chunks = [];
    document.querySelectorAll('script:not([src])').forEach(s => {
      if (s.textContent.length < 2_000_000) chunks.push(s.textContent);
    });
    document.querySelectorAll('a[href], [data-src], [data-video], [data-url], [data-file], [data-config], [data-setup]').forEach(el => {
      for (const a of el.attributes) if (a.name === 'href' || a.name.startsWith('data-')) chunks.push(a.value);
    });
    for (const c of chunks) for (const m of c.matchAll(MEDIA_RE)) push(unescape(m[0]), 'scrape');
  }

  let t;
  const later = () => { clearTimeout(t); t = setTimeout(scan, 800); };
  scan();
  new MutationObserver(later).observe(document.documentElement, {
    subtree: true, childList: true, attributes: true, attributeFilter: ['src'],
  });
  document.addEventListener('play', scan, true);
  document.addEventListener('loadedmetadata', scan, true);
})();
