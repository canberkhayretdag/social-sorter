// Runs in the extension's isolated world. Relays requests from content.js
// (page world, no chrome.* access) to background.js and back.
const isMedia = (m, kind) =>
  m && typeof m.b64 === 'string' && typeof m.mime === 'string' && new RegExp(`^(${kind})/`).test(m.mime);

const ALLOWED = {
  transcribe: (p) => isMedia(p.audio, 'audio|video') && { type: 'transcribe', audio: { b64: p.audio.b64, mime: p.audio.mime } },
  ocr: (p) =>
    (p.cover == null || isMedia(p.cover, 'image')) &&
    (p.first == null || isMedia(p.first, 'image')) &&
    { type: 'ocr', cover: p.cover || null, first: p.first || null },
  style: (p) =>
    typeof p.corpus === 'string' && p.corpus.length <= 200000 &&
    typeof p.stats === 'string' && p.stats.length <= 20000 &&
    { type: 'style', platform: p.platform === 'LinkedIn' ? 'LinkedIn' : 'X', metric: p.metric === 'reactions' ? 'reactions' : 'views', username: String(p.username || '').slice(0, 64), lang: p.lang === 'en' ? 'en' : 'tr', stats: p.stats, corpus: p.corpus }
};

window.addEventListener('message', (e) => {
  if (e.source !== window || e.origin !== location.origin) return;
  const d = e.data;
  if (!d || d.__rs !== 'req' || typeof d.id !== 'string') return;
  const p = d.payload;
  const build = p && ALLOWED[p.type];
  const msg = build && build(p);
  if (!msg) return;
  const reply = (resp) => window.postMessage({ __rs: 'res', id: d.id, resp }, location.origin);
  try {
    chrome.runtime.sendMessage(msg, (resp) => {
      if (chrome.runtime.lastError) reply({ ok: false, error: chrome.runtime.lastError.message });
      else reply(resp || { ok: false, error: 'Empty response' });
    });
  } catch (err) {
    // happens after the extension is reloaded: the old page needs a refresh
    reply({ ok: false, error: 'The extension was reloaded, reload this page (' + err.message + ')' });
  }
});
