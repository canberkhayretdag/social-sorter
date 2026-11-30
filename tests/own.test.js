const { JSDOM } = require('jsdom');
const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'content.js'), 'utf8');
function run(body, label) {
  const dom = new JSDOM(`<!doctype html><body><main>${body}</main></body>`, { url: 'https://www.linkedin.com/in/me/', runScripts: 'outside-only' });
  const w = dom.window; w.__RS_TEST__ = {}; w.TextEncoder = TextEncoder; w.scrollTo = () => {}; w.fetch = async () => ({ ok: false });
  w.eval(src); const api = w.__RS_TEST__.api; api.ensureUI(); api.ui.fab.click();
  const opts = [...api.ui.sort.options].map(o => o.textContent).join(', ');
  console.log(label, opts, '| selected=' + api.ui.sort.value, '| status=' + api.ui.status.textContent);
  w.close();
  return { opts, selected: api.ui.sort.value };
}
const own = run('<a href="/analytics/post-summary/urn:li:activity:1/">x</a>', 'own  :');
const other = run('<a href="/in/someone/">x</a>', 'other:');
const ok = own.selected === 'views' && own.opts.startsWith('Impressions') && other.selected === 'likes' && !other.opts.includes('Impressions');
console.log(ok ? 'ALL PASS' : 'FAIL');
process.exit(ok ? 0 : 1);
