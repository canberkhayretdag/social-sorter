const { JSDOM } = require('jsdom');
const fs = require('fs');
const src = fs.readFileSync(require('path').join(__dirname, '..', 'content.js'), 'utf8');
const errors = [];
for (const url of ['https://www.linkedin.com/in/me/recent-activity/all/', 'https://www.instagram.com/someone/reels/', 'https://x.com/someone', 'https://www.tiktok.com/@someone']) {
  const dom = new JSDOM('<!doctype html><body><main></main></body>', { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.__RS_TEST__ = {};
  w.TextEncoder = TextEncoder; w.scrollTo = () => {}; w.fetch = async () => ({ ok: false, status: 0, json: async () => ({}) });
  w.addEventListener('error', (e) => errors.push(url + ' ' + e.message));
  try { w.eval(src); } catch (e) { errors.push(url + ' ' + e.message); }
  const api = w.__RS_TEST__.api;
  try { api && api.ensureUI && api.ensureUI(); } catch (e) { errors.push(url + ' ensureUI ' + e.message); }
  console.log(url.split('/')[2], api ? 'api=' + api.platform : 'NO API', 'uiSort=' + !!(api && api.ui && api.ui.sort));
  if (!api || !api.ui.sort) errors.push(url + ' panel not built');
  w.close();
}
console.log(errors.length ? errors : 'ALL PASS');
process.exit(errors.length ? 1 : 0);
