const { JSDOM } = require('jsdom');
const fs = require('fs');
const src = fs.readFileSync(require('path').join(__dirname, '..', 'content.js'), 'utf8');
const s = src.slice(src.indexOf('  function parseCount(t) {'), src.indexOf('  const linkedin = {'));
const rc = src.slice(src.indexOf('    readCard(li, username) {'), src.indexOf('    keep(item, username) {', src.indexOf('    readCard(li, username) {'))).trim().replace(/,$/, '');
const card = (inner) => `<div role="listitem">${inner}<button><svg id="thumbs-up-x"></svg><span>12</span></button><button><svg id="comment-x"></svg><span>3</span></button></div>`;
const html = `<main>
${card('<div data-testid="expandable-text-box">fiber post</div>')}
${card('<div id="translatable-commentary-ShareUrn(shareId=7200000000000000002)"></div><div data-testid="expandable-text-box">share post</div>')}
${card('<a href="/analytics/post-summary/urn:li:activity:7300000000000000003/"><span>1.387 gösterim</span></a><div data-testid="expandable-text-box">own post</div>')}
${card('<a href="https://www.linkedin.com/campaignmanager/boost?x=urn%3Ali%3Ashare%3A7500000000000000001"></a><div data-testid="expandable-text-box">boost post</div>')}
${card('<div data-testid="expandable-text-box">nothing post</div>')}
</main>`;
const dom = new JSDOM(html, { url: 'https://www.linkedin.com/in/me/recent-activity/all/' });
const w = dom.window;
Object.defineProperty(w.HTMLElement.prototype, 'innerText', { get() { return this.textContent; } });
const cards = [...w.document.querySelectorAll('[role=listitem]')];
// fake React fiber on the first card
cards[0].__reactFiber$abc = { child: { memoizedProps: { x: 1 }, sibling: null, child: { memoizedProps: { _payload: { value: '{"urn":"urn:li:activity:7100000000000000001"}' } } } } };
const L = (new Function("window","document", s + "\nreturn {" + rc + "};"))(w, w.document); console.log(Object.keys(L));
const out = cards.map((c) => L.readCard(c, 'me'));
let ok = true; const exp = [
  ['7100000000000000001', '/feed/update/urn:li:activity:7100000000000000001/'],
  ['7200000000000000002', '/feed/update/urn:li:share:7200000000000000002/'],
  ['7300000000000000003', '/feed/update/urn:li:activity:7300000000000000003/'],
  ['7500000000000000001', '/feed/update/urn:li:share:7500000000000000001/'],
  [null, '/in/me/recent-activity/all/'],
];
out.forEach((o, i) => {
  const [id, url] = exp[i];
  const good = (id ? o.id === id : o.id.startsWith('h')) && o.url.endsWith(url);
  if (!good) ok = false;
  console.log(good ? 'OK ' : 'BAD', o.id, o.url.replace('https://www.linkedin.com', ''), 'views=' + o.views, 'eng=' + (o.engagement && o.engagement.toFixed(3)), 'likes=' + o.likes);
});
if (out[2].views !== 1387) { ok = false; console.log('BAD views'); }
console.log(ok ? 'ALL PASS' : 'FAIL'); process.exit(ok ? 0 : 1);
