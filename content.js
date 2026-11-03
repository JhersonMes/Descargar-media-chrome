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
    if (!out.length) return;
    try {
      chrome.runtime.sendMessage({ type: 'dom-media', items: out }).catch(() => {});
    } catch { /* extensión recargada: contexto invalidado */ }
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
