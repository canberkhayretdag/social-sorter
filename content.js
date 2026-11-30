(() => {

  // How it works (Nov 2026):
  // - Nothing is requested until you press "Load & sort".
  // - Each site loads a profile's posts with its own request (Instagram graphql, X graphql,
  //   TikTok /api/post/item_list/). We passively remember that request (it carries the ids and
  //   tokens), then replay it with our own cursor to page through every post.
  // - Media (video, audio, images, subtitles) is downloaded by this page script. Transcription and
  //   on-screen text go to background.js (via bridge.js) as bytes; only background.js has the
  //   OpenAI key.

  const origFetch = window.fetch.bind(window);
  const fmt = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const num = (v) => (v == null || v === '' ? null : Number(v));
  const ZIP_MAX_BYTES = 400 * 1024 * 1024; // start a new zip part above this (everything is built in memory)
  const MAX_TRANSCRIBE_BYTES = 25 * 1024 * 1024;

  function findAll(obj, test, out = [], depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 60) return out;
    if (test(obj)) out.push(obj);
    for (const v of Object.values(obj)) findAll(v, test, out, depth + 1);
    return out;
  }
  function firstSeg() {
    return location.pathname.split('/').filter(Boolean)[0] || '';
  }

  // =====================================================================
  // Platforms
  // =====================================================================

  // ---------- Instagram ----------
  const IG_EPOCH = 1314220021721; // media id >> 23 = ms since this epoch
  const instagram = {
    id: 'instagram',
    label: 'Instagram',
    unit: 'reels',
    cardRatio: '177.78%',
    sortKeys: [
      ['views', 'Views'], ['likes', 'Likes'], ['comments', 'Comments'],
      ['engagement', 'Engagement rate'], ['date', 'Date']
    ],
    kinds: false,
    firstFrameLabel: 'First frame',
    reserved: new Set(['explore', 'reels', 'reel', 'p', 'direct', 'accounts', 'stories', 'tv', 'about', 'developer', 'legal', 'web', 'challenge', 'emails', 'session', 'ar', 'topics', 'directory', 'your_activity', 'notifications', 'lite', 'api', 'graphql']),
    currentUser() {
      const seg = firstSeg();
      return seg && !this.reserved.has(seg.toLowerCase()) ? seg : null;
    },
    matchRequest(url, method, body) {
      return String(url).includes('graphql') && typeof body === 'string' && body.includes('ProfileReelsTabContentQuery');
    },
    async prepare(u) {
      if (location.pathname.startsWith(`/${u}/reels`)) return true;
      const link = document.querySelector(`a[href="/${u}/reels/"]`);
      if (!link) {
        try { sessionStorage.setItem('socialSorterAutoStart', u); } catch {}
        location.href = `/${u}/reels/`;
        return false;
      }
      link.click();
      await sleep(1500);
      return true;
    },
    async fetchPage(t, cursor) {
      const p = new URLSearchParams(t.body);
      const vars = JSON.parse(p.get('variables') || '{}');
      vars.after = cursor || null;
      vars.first = 12;
      p.set('variables', JSON.stringify(vars));
      const r = await origFetch(t.url, { method: 'POST', credentials: 'include', headers: t.headers, body: p.toString() });
      const j = await readJson(r);
      const conn = j?.data?.fetch__XDTUserDict?.clips_connection || findAll(j?.data, (o) => o.clips_connection)[0]?.clips_connection;
      if (!conn) throw new Error(j?.errors?.[0]?.message || 'Instagram changed its response format.');
      const raws = (conn.edges || []).map((e) => e?.node?.media || e?.node).filter((m) => m?.code);
      const next = conn.page_info?.end_cursor || null;
      return { raws, cursor: next, more: !!(conn.page_info?.has_next_page && next) };
    },
    normalize(m, username) {
      const pk = String(m.pk || String(m.id || '').split('_')[0]);
      const c = m.image_versions2?.candidates || [];
      const vertical = c.filter((x) => x.height > x.width).sort((a, b) => b.width * b.height - a.width * a.height);
      const small = [...c].sort((a, b) => a.width - b.width).find((x) => x.width >= 300);
      const views = num(m.play_count ?? m.ig_play_count ?? m.view_count);
      const likes = num(m.like_count);
      const comments = num(m.comment_count);
      let date = m.taken_at || 0;
      if (!date) try { date = Math.floor((Number(BigInt(pk) >> 23n) + IG_EPOCH) / 1000); } catch {}
      return {
        id: pk, code: m.code, username: m.user?.username || username, kind: 'video',
        url: `https://www.instagram.com/reel/${m.code}/`,
        thumb: (small || c[0])?.url || '',
        coverUrl: (vertical[0] || c[0])?.url || null,
        views, likes, comments, shares: null, saves: null, quotes: null,
        engagement: views ? ((likes || 0) + (comments || 0)) / views : null,
        date, caption: null, duration: null, text: null
      };
    },
    // Instagram needs one extra request per reel for the video file, audio track, first frame and caption
    async details(t, item) {
      if (item._details) return item._details;
      const h = {};
      for (const k of Object.keys(t.headers)) if (/^x-(ig-app-id|csrftoken)$/i.test(k)) h[k] = t.headers[k];
      const r = await origFetch(`/api/v1/media/${item.id}/info/`, { headers: h, credentials: 'include' });
      const it = (await readJson(r))?.items?.[0];
      if (!it) throw new Error('Reel info came back empty');
      const vv = it.video_versions || [];
      const add = it.image_versions2?.additional_candidates || {};
      const d = {
        videoUrl: vv.length ? [...vv].sort((a, b) => b.width * b.height - a.width * a.height)[0].url : null,
        audio: audioFromDash(it.video_dash_manifest),
        firstFrameUrl: add.first_frame?.url || add.igtv_first_frame?.url || null,
        subtitleUrl: null,
        hasAudio: it.has_audio !== false
      };
      item.caption = (it.caption?.text || '').trim();
      item.duration = it.video_duration ?? null;
      item._details = d;
      await sleep(400 + Math.random() * 500); // keep Instagram requests spaced out
      return d;
    }
  };

  // The Instagram DASH manifest has a separate audio-only track; that's all transcription needs.
  function audioFromDash(xml) {
    if (!xml) return null;
    try {
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      const reps = [...doc.getElementsByTagName('Representation')].filter((rep) => {
        const own = rep.getAttribute('mimeType') || '';
        const parent = rep.parentElement;
        const set = (parent?.getAttribute('mimeType') || '') + (parent?.getAttribute('contentType') || '');
        return own.includes('audio') || set.includes('audio');
      });
      reps.sort((a, b) => (+b.getAttribute('bandwidth') || 0) - (+a.getAttribute('bandwidth') || 0));
      const base = reps[0]?.getElementsByTagName('BaseURL')[0]?.textContent?.trim();
      return base ? { url: base, mime: 'audio/mp4' } : null;
    } catch {
      return null;
    }
  }

  // ---------- X ----------
  const X_TIMELINES = /\/(UserTweets|UserOriginalsTimeline|UserMedia|UserTweetsAndReplies)(\?|$)/;
  const x = {
    id: 'x',
    label: 'X',
    unit: 'posts',
    cardRatio: '100%',
    sortKeys: [
      ['views', 'Views'], ['likes', 'Likes'], ['shares', 'Reposts'], ['comments', 'Replies'],
      ['saves', 'Bookmarks'], ['quotes', 'Quotes'], ['engagement', 'Engagement rate'], ['date', 'Date']
    ],
    kinds: true,
    textFirst: true,
    style: true,
    primaryLabel: 'views',
    firstFrameLabel: 'First frame',
    reserved: new Set(['home', 'explore', 'notifications', 'messages', 'i', 'settings', 'search', 'compose', 'jobs', 'communities', 'premium', 'verified-choose', 'login', 'logout', 'signup', 'tos', 'privacy', 'hashtag', 'intent', 'share']),
    currentUser() {
      const seg = firstSeg();
      if (!seg || this.reserved.has(seg.toLowerCase())) return null;
      if (location.pathname.split('/').filter(Boolean)[1] === 'status') return null;
      return seg;
    },
    matchRequest(url) {
      try { return new URL(url, location.origin).pathname.includes('/graphql/') && X_TIMELINES.test(new URL(url, location.origin).pathname); } catch { return false; }
    },
    async prepare() { return true; },
    async fetchPage(t, cursor) {
      const u = new URL(t.url, location.origin);
      const vars = JSON.parse(u.searchParams.get('variables') || '{}');
      if (cursor) vars.cursor = cursor; else delete vars.cursor;
      vars.count = 20;
      u.searchParams.set('variables', JSON.stringify(vars));
      const h = { ...t.headers };
      delete h['x-client-transaction-id']; // tied to the original request; not needed for replays
      const r = await origFetch(u.href, { credentials: 'include', headers: h });
      const j = await readJson(r);
      if (!j?.data) throw new Error(j?.errors?.[0]?.message || 'X changed its response format.');
      const raws = findAll(j, (o) => o.itemType === 'TimelineTweet' && o.tweet_results?.result)
        .map((o) => {
          const res = o.tweet_results.result;
          return res.__typename === 'TweetWithVisibilityResults' ? res.tweet : res;
        })
        .filter((tw) => tw?.legacy && tw.rest_id && !tw.legacy.retweeted_status_result);
      const next = findAll(j, (o) => o.cursorType === 'Bottom')[0]?.value || null;
      return { raws, cursor: next, more: !!(next && next !== cursor && raws.length) };
    },
    normalize(tw, username) {
      const L = tw.legacy;
      const user = tw.core?.user_results?.result;
      const screen = user?.core?.screen_name || user?.legacy?.screen_name || username;
      const media = L.extended_entities?.media || L.entities?.media || [];
      const video = media.find((m) => m.type === 'video' || m.type === 'animated_gif');
      const photo = media.find((m) => m.type === 'photo');
      const mp4 = (video?.video_info?.variants || []).filter((v) => v.content_type === 'video/mp4').sort((a, b) => (a.bitrate || 0) - (b.bitrate || 0));
      const views = num(tw.views?.count);
      const likes = num(L.favorite_count), comments = num(L.reply_count), shares = num(L.retweet_count);
      const saves = num(L.bookmark_count), quotes = num(L.quote_count);
      const text = (tw.note_tweet?.note_tweet_results?.result?.text || L.full_text || '').replace(/\s*https:\/\/t\.co\/\w+$/, '').trim();
      const thumb = (video || photo)?.media_url_https || null;
      return {
        id: tw.rest_id, code: tw.rest_id, username: screen,
        _author: screen,
        kind: video ? 'video' : photo ? 'image' : 'text',
        url: `https://x.com/${screen}/status/${tw.rest_id}`,
        thumb: thumb ? thumb + (thumb.includes('?') ? '' : '?name=small') : '',
        coverUrl: thumb,
        views, likes, comments, shares, saves, quotes,
        engagement: views ? ((likes || 0) + (comments || 0) + (shares || 0) + (quotes || 0) + (saves || 0)) / views : null,
        date: Math.floor((Date.parse(L.created_at) || 0) / 1000),
        caption: text, text,
        duration: video?.video_info?.duration_millis != null ? video.video_info.duration_millis / 1000 : null,
        _details: {
          // ~720p is plenty for research and keeps the zip small (1080p files are 4-5x bigger)
          videoUrl: mp4.length ? (mp4.filter((v) => (v.bitrate || 0) <= 2500000).pop() || mp4[0]).url : null,
          audio: mp4.length ? { url: mp4[0].url, mime: 'video/mp4' } : null, // smallest file is enough for speech
          firstFrameUrl: null,
          subtitleUrl: null,
          hasAudio: video?.type !== 'animated_gif'
        }
      };
    },
    keep(item, username) {
      return !item._author || item._author.toLowerCase() === String(username).toLowerCase();
    },
    async details(t, item) { return item._details; }
  };

  // ---------- TikTok ----------
  const tiktok = {
    id: 'tiktok',
    label: 'TikTok',
    unit: 'videos',
    cardRatio: '177.78%',
    sortKeys: [
      ['views', 'Views'], ['likes', 'Likes'], ['comments', 'Comments'], ['shares', 'Shares'],
      ['saves', 'Saves'], ['engagement', 'Engagement rate'], ['date', 'Date']
    ],
    kinds: true,
    firstFrameLabel: 'Original cover', // TikTok's originCover; not guaranteed to be the very first frame
    currentUser() {
      const parts = location.pathname.split('/').filter(Boolean);
      if (parts.length !== 1 || !parts[0].startsWith('@')) return null; // only on the profile page itself
      return parts[0].slice(1);
    },
    matchRequest(url) {
      return String(url).includes('/api/post/item_list/');
    },
    async prepare() { return true; },
    async fetchPage(t, cursor) {
      const u = new URL(t.url, location.origin);
      u.searchParams.set('cursor', String(cursor || 0));
      const r = await origFetch(u.href, { credentials: 'include', headers: t.headers });
      const j = await readJson(r);
      if (!j || !Array.isArray(j.itemList) && j.hasMore == null) throw new Error(j?.status_msg || 'TikTok changed its response format.');
      const raws = (j.itemList || []).filter((it) => it?.id);
      const next = j.cursor != null ? String(j.cursor) : null;
      return { raws, cursor: next, more: !!(j.hasMore && next && next !== String(cursor)) };
    },
    normalize(it, username) {
      const v = it.video || {};
      const s = it.statsV2 || it.stats || {};
      const st = it.stats || {};
      const pick = (a, b) => num(a ?? b);
      const views = pick(s.playCount, st.playCount), likes = pick(s.diggCount, st.diggCount);
      const comments = pick(s.commentCount, st.commentCount), shares = pick(s.shareCount, st.shareCount);
      const saves = pick(s.collectCount, st.collectCount);
      const author = it.author?.uniqueId || username;
      const isPhoto = !!it.imagePost;
      const gears = (v.bitrateInfo || [])
        .map((b) => ({ url: b.PlayAddr?.UrlList?.[0], bitrate: b.Bitrate || 0, size: Number(b.PlayAddr?.DataSize) || 0 }))
        .filter((b) => b.url)
        .sort((a, b) => a.bitrate - b.bitrate);
      const asr = (v.subtitleInfos || []).find((sub) => sub.Source === 'ASR' && /vtt/i.test(sub.Format || '') && sub.Url);
      const photoCover = it.imagePost?.cover?.imageURL?.urlList?.[0] || it.imagePost?.images?.[0]?.imageURL?.urlList?.[0] || null;
      const cover = v.cover || photoCover;
      return {
        id: String(it.id), code: String(it.id), username: author,
        kind: isPhoto ? 'image' : 'video',
        url: `https://www.tiktok.com/@${author}/${isPhoto ? 'photo' : 'video'}/${it.id}`,
        thumb: cover || '',
        coverUrl: cover || null,
        views, likes, comments, shares, saves, quotes: null,
        engagement: views ? ((likes || 0) + (comments || 0) + (shares || 0) + (saves || 0)) / views : null,
        date: Number(it.createTime) || 0,
        caption: (it.desc || '').trim(), text: null,
        duration: isPhoto ? null : (v.duration ?? null),
        _details: {
          videoUrl: isPhoto ? null : (gears.length ? gears[gears.length - 1].url : v.playAddr || null),
          audio: isPhoto ? null : (gears.length ? { url: gears[0].url, mime: 'video/mp4' } : v.playAddr ? { url: v.playAddr, mime: 'video/mp4' } : null),
          firstFrameUrl: !isPhoto && v.originCover && v.originCover !== v.cover ? v.originCover : null,
          subtitleUrl: asr?.Url || null, // TikTok's own speech recognition: free transcript
          hasAudio: !isPhoto
        }
      };
    },
    async details(t, item) { return item._details; }
  };

  // ---------- LinkedIn ----------
  // LinkedIn renders posts with server components and loads the counts separately, so instead of
  // replaying requests we scroll the page, let LinkedIn load the next batch itself, and read the cards.
  function parseCount(t) {
    if (!t) return 0;
    const s = t.replace(/\s/g, '');
    const m = s.match(/^([\d.,]+)([KkBbMm]n?)?$/);
    if (!m) return null;
    const suf = (m[2] || '').toLowerCase();
    if (suf) return Math.round(Number(m[1].replace(',', '.')) * (suf.startsWith('m') ? 1e6 : 1e3)); // K / B(in) / M(n)
    return Number(m[1].replace(/[.,](?=\d{3}(\D|$))/g, '').replace(',', '.')); // 2.425 / 2,425
  }
  function cardCount(card, iconPrefix) {
    const svg = card.querySelector(`svg[id^="${iconPrefix}"]`);
    const btn = svg?.closest('button, a, [role="button"]');
    if (!btn) return null;
    const t = [...btn.querySelectorAll('span, p')].map((e) => (e.childElementCount === 0 ? e.textContent.trim() : '')).find((x) => /^\d[\d.,]*\s*([KkBbMm]n?)?$/.test(x));
    return t ? parseCount(t) : 0;
  }
  // The post's activity URN isn't in the card's HTML (only for some posts), but it is in the props React keeps
  // for the card's own components. Read-only: walk the card's fiber subtree and look for it.
  function fiberActivityId(el) {
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber'));
    const stack = [key && el[key] && el[key].child];
    let n = 0;
    while (stack.length && n < 400) {
      const f = stack.pop();
      if (!f) continue;
      n++;
      const props = f.memoizedProps;
      if (props && typeof props === 'object') {
        for (const [k, v] of Object.entries(props)) {
          if (k === 'children') continue;
          let str = null;
          if (typeof v === 'string') str = v;
          else if (v && typeof v === 'object') { try { str = JSON.stringify(v, (kk, vv) => (kk === 'children' ? undefined : vv)); } catch {} }
          const m = str && str.match(/urn:li:activity:(\d{18,20})/);
          if (m) return m[1];
        }
      }
      stack.push(f.sibling, f.child);
    }
    return null;
  }
  function textKey(t) {
    let h = 0;
    for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0;
    return 'h' + (h >>> 0).toString(36);
  }

  const linkedin = {
    id: 'linkedin',
    label: 'LinkedIn',
    unit: 'posts',
    cardRatio: '100%',
    primary: 'likes',
    primaryLabel: 'reactions',
    primaryIcon: '👍 ',
    sortKeys: [['likes', 'Reactions'], ['comments', 'Comments'], ['shares', 'Reposts'], ['total', 'Total engagement'], ['date', 'Date']],
    kinds: true,
    textFirst: true,
    style: true,
    noVideo: true, // LinkedIn streams video over HLS with no per-post file link
    mode: 'dom',
    firstFrameLabel: 'First frame',
    currentUser() {
      const parts = location.pathname.split('/').filter(Boolean);
      return parts[0] === 'in' && parts[1] ? decodeURIComponent(parts[1]) : null;
    },
    matchRequest() { return false; },
    async prepare(u) {
      if (/\/recent-activity\//.test(location.pathname)) return true;
      try { sessionStorage.setItem('socialSorterAutoStart', u); } catch {}
      location.href = `/in/${encodeURIComponent(u)}/recent-activity/all/`;
      return false;
    },
    scroller() {
      const main = document.querySelector('main');
      return main && main.scrollHeight > main.clientHeight + 50 ? main : document.scrollingElement;
    },
    collect(username) {
      const root = document.querySelector('main') || document.body;
      let cards = [...root.querySelectorAll('[role="listitem"]')].filter((li) => li.querySelector('svg[id^="thumbs-up"]'));
      cards = cards.filter((li) => !cards.some((o) => o !== li && o.contains(li)));
      return cards.map((li) => this.readCard(li, username)).filter(Boolean);
    },
    readCard(li, username) {
      // The commentary element names the post's share / ugcPost id; on your own posts the analytics link
      // also carries the activity id. Links must use the matching URN type or LinkedIn says "post not found".
      const tid = li.querySelector('[id^="translatable-commentary"]')?.id || '';
      const share = (tid.match(/ShareUrn\(shareId=(\d+)\)/) || [])[1];
      const ugc = (tid.match(/UserGeneratedContentPostUrn\(userGeneratedContentId=(\d+)\)/) || tid.match(/UgcPostUrn\(\w+=(\d+)\)/) || [])[1];
      const act = [...li.querySelectorAll('a[href*="urn:li:activity:"]')].map((a) => (a.getAttribute('href').match(/urn:li:activity:(\d+)/) || [])[1]).find(Boolean);
      // posts in your own UI language have no translate widget, and only your own posts have an analytics link,
      // so the React props are the main source; the boost link (own posts) is a last resort
      const boost = (decodeURIComponent(li.querySelector('a[href*="campaignmanager/boost"]')?.getAttribute('href') || '').match(/urn:li:(share|ugcPost):(\d{18,20})/) || []);
      let activity = null;
      try { activity = fiberActivityId(li); } catch {}
      activity = activity || act;
      const text0 = li.querySelector('[data-testid="expandable-text-box"]')?.innerText.trim() || '';
      const id = activity || share || ugc || boost[2] || (text0 ? textKey(text0) : null);
      if (!id) return null;
      const urn = activity ? `urn:li:activity:${activity}` : share ? `urn:li:share:${share}` : ugc ? `urn:li:ugcPost:${ugc}` : boost[2] ? `urn:li:${boost[1]}:${boost[2]}` : null;
      // impressions are only shown on your own posts ("64 gösterim" / "64 impressions")
      const imprText = [...li.querySelectorAll('span, p, a')]
        .map((e) => (e.childElementCount === 0 ? e.textContent.trim() : ''))
        .find((t) => /^[\d.,]+\s*([KkBbMm]n?)?\s+(gösterim|impressions?)$/i.test(t));
      const views = imprText ? parseCount(imprText.replace(/\s+(gösterim|impressions?)$/i, '')) : null;
      const text = li.querySelector('[data-testid="expandable-text-box"]')?.innerText.trim() || '';
      const imgs = [...li.querySelectorAll('img')].filter((i) => /\/(image-shrink|feedshare|document|videocover)[^/]*\//.test(i.currentSrc || i.src));
      const video = li.querySelector('video, [data-testid="poster-background"], [data-vjs-player]') || imgs.find((i) => /videocover/.test(i.src));
      // a profile link outside the post text that isn't this profile means it's someone else's post being reposted
      const vanity = (a) => decodeURIComponent((a.getAttribute('href').split('/in/')[1] || '').split(/[/?#]/)[0]);
      const other = [...li.querySelectorAll('a[href*="/in/"]')]
        .filter((a) => !a.closest('[data-testid="expandable-text-box"]'))
        .map(vanity)
        .find((v) => v && v.toLowerCase() !== String(username).toLowerCase());
      const actor = other || username;
      const likes = cardCount(li, 'thumbs-up'), comments = cardCount(li, 'comment'), shares = cardCount(li, 'arrows-swap');
      const img = imgs[0] ? imgs[0].currentSrc || imgs[0].src : null;
      let date = 0;
      if (/^\d+$/.test(id)) try { date = Math.floor(Number(BigInt(id) >> 22n) / 1000); } catch {} // the id carries its timestamp
      return {
        id, code: id, username: actor, _author: actor,
        kind: video ? 'video' : img ? 'image' : 'text',
        url: urn ? `https://www.linkedin.com/feed/update/${urn}/` : `https://www.linkedin.com/in/${encodeURIComponent(username)}/recent-activity/all/`,
        thumb: img || '', coverUrl: img,
        views, likes, comments, shares, saves: null, quotes: null,
        total: (likes || 0) + (comments || 0) + (shares || 0),
        engagement: views ? ((likes || 0) + (comments || 0) + (shares || 0)) / views : null,
        date, caption: text, text, duration: null,
        _details: { videoUrl: null, audio: null, firstFrameUrl: null, subtitleUrl: null, hasAudio: false }
      };
    },
    keep(item, username) {
      return !item._author || item._author.toLowerCase() === String(username).toLowerCase(); // skip reposts of others
    },
    async details(t, item) { return item._details; }
  };

  const host = location.hostname;
  const P = host.endsWith('instagram.com') ? instagram
    : host === 'x.com' || host === 'twitter.com' ? x
    : host.endsWith('tiktok.com') ? tiktok
    : host.endsWith('linkedin.com') ? linkedin
    : null;
  if (!P) return;
  // defaults: everything except LinkedIn ranks by views and replays the site's own request
  const DEFAULTS = { primary: 'views', primaryLabel: 'views', primaryIcon: '▶ ', textFirst: false, style: false, noVideo: false, mode: 'api' };
  for (const [k, v] of Object.entries(DEFAULTS)) if (P[k] === undefined) P[k] = v;
  const score = (i) => i[P.primary];
  const metricName = () => (P.primary === 'views' ? 'views' : 'reactions');

  async function readJson(r) {
    if (r.status === 429) throw new Error(`${P.label} rate limit (429). Wait a few minutes.`);
    if (!r.ok) throw new Error(`${P.label} request failed (${r.status})`);
    try { return JSON.parse(await r.text()); } catch { throw new Error(`${P.label} did not return JSON. Reload the page and try again.`); }
  }

  // =====================================================================
  // Passively remember the site's own "load this profile's posts" request
  // =====================================================================
  let tpl = null; // { user, url, method, headers, body }

  function saveTemplate(url, method, headers, body) {
    try {
      if (!P.matchRequest(url, method, body)) return;
      tpl = { user: P.currentUser(), url: String(url), method: method || 'GET', headers: { ...headers }, body: typeof body === 'string' ? body : null };
    } catch {}
  }

  // LinkedIn is read from the page, so there is no request to capture and fetch / XMLHttpRequest stay untouched
  if (P.mode !== 'dom') {
    const XP = XMLHttpRequest.prototype;
    const xOpen = XP.open, xSend = XP.send, xSetHeader = XP.setRequestHeader;
    XP.open = function (method, url) {
      this.__rsUrl = url;
      this.__rsMethod = method;
      this.__rsHeaders = {};
      return xOpen.apply(this, arguments);
    };
    XP.setRequestHeader = function (k, v) {
      if (this.__rsHeaders) this.__rsHeaders[k] = v;
      return xSetHeader.apply(this, arguments);
    };
    XP.send = function (body) {
      saveTemplate(this.__rsUrl, this.__rsMethod, this.__rsHeaders, body);
      return xSend.apply(this, arguments);
    };
    window.fetch = function (input, init) {
      try {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
        const method = init?.method || (typeof input === 'object' && input?.method) || 'GET';
        const hd = init?.headers || (typeof input === 'object' && input?.headers) || {};
        const headers = hd instanceof Headers ? Object.fromEntries(hd.entries()) : Array.isArray(hd) ? Object.fromEntries(hd) : hd;
        if (url) saveTemplate(url, method, headers, init?.body);
      } catch {}
      return origFetch.apply(this, arguments);
    };
  }

  async function ensureTemplate(u) {
    if (tpl && tpl.user === u) return tpl;
    if (!(await P.prepare(u))) return null;
    // scroll so the site fires its next-page request
    const startY = window.scrollY;
    for (let i = 0; i < 16; i++) {
      if (tpl && tpl.user === u) break;
      window.scrollBy(0, 2000);
      await sleep(800);
    }
    window.scrollTo(0, startY);
    if (tpl && tpl.user === u) return tpl;
    throw new Error(`${P.label} request wasn't captured. Reload the page, scroll down a little, then try again.`);
  }

  // =====================================================================
  // Loading
  // =====================================================================
  let state = freshState(null);
  function freshState(username) {
    return { username, items: [], seen: new Set(), byId: new Map(), cursor: null, more: true, loading: false, busy: false, abort: false, desc: true, started: false, stylePrompt: null };
  }

  async function loadAll() {
    const s = state;
    if (s.loading || s.busy || !s.username) return;
    s.items = []; s.seen = new Set(); s.byId = new Map(); s.cursor = null; s.more = true; s.stylePrompt = null;
    s.loading = true; s.abort = false; s.started = true;
    syncButtons();
    render();
    try {
      if (s === state) setStatus('Getting ready…');
      if (P.mode === 'dom') { await loadFromPage(s); return; }
      const t = await ensureTemplate(s.username);
      if (!t) return;
      let emptyPages = 0;
      while (s.more && !s.abort) {
        if (s === state) setStatus(`Loading… ${s.items.length}`);
        const page = await P.fetchPage(t, s.cursor);
        let added = 0;
        for (const raw of page.raws) {
          const item = P.normalize(raw, s.username);
          if (!item?.id || s.seen.has(item.id)) continue;
          if (P.keep && !P.keep(item, s.username)) continue;
          s.seen.add(item.id);
          s.items.push(item);
          added++;
        }
        s.cursor = page.cursor;
        s.more = page.more;
        emptyPages = added ? 0 : emptyPages + 1;
        if (emptyPages >= 3) s.more = false; // the site keeps returning nothing new: we're at the end
        if (s === state) render();
        // polite delay between pages so the account doesn't get flagged
        if (s.more && !s.abort) await sleep(900 + Math.random() * 900);
      }
      if (s === state) setStatus(s.more ? `Stopped · ${s.items.length} ${P.unit}` : `All loaded · ${s.items.length} ${P.unit}`);
    } catch (e) {
      if (s === state) setStatus('⚠ ' + e.message);
    } finally {
      s.loading = false;
      if (s === state) {
        syncButtons();
        render();
      }
    }
  }

  // LinkedIn shows impressions only on your own posts. When they're there, rank by them (like views elsewhere).
  const LI_REACTIONS = { primary: 'likes', primaryLabel: 'reactions', primaryIcon: '👍 ', sortKeys: linkedin.sortKeys };
  const LI_IMPRESSIONS = {
    primary: 'views', primaryLabel: 'impressions', primaryIcon: '👁 ',
    sortKeys: [['views', 'Impressions'], ['likes', 'Reactions'], ['comments', 'Comments'], ['shares', 'Reposts'], ['engagement', 'Engagement rate'], ['total', 'Total engagement'], ['date', 'Date']]
  };
  // Your own profile and activity pages carry post-analytics / boost links; other people's don't.
  // Lets the panel open in impressions mode before anything is loaded.
  const liOwnProfile = () => P.id === 'linkedin' && !!document.querySelector('main a[href*="/analytics/"], main a[href*="campaignmanager/boost"]');
  function setLinkedInMode(mode) {
    if (P.id !== 'linkedin' || P.primary === mode.primary) return;
    Object.assign(P, mode);
    if (built) {
      const keep = ui.sort.value;
      ui.sort.replaceChildren(...P.sortKeys.map(([v, l]) => h('option', { value: v }, l)));
      ui.sort.value = mode === LI_IMPRESSIONS ? 'views' : P.sortKeys.some(([v]) => v === keep) ? keep : 'likes';
    }
  }

  // LinkedIn: read the cards on the page, scroll like a person so LinkedIn loads the next batch itself.
  async function loadFromPage(s) {
    if (!(await P.prepare(s.username))) return;
    if (liOwnProfile()) setLinkedInMode(LI_IMPRESSIONS);
    let stale = 0;
    while (!s.abort && stale < 4) {
      let added = 0;
      for (const item of P.collect(s.username)) {
        if (P.keep && !P.keep(item, s.username)) continue;
        const old = s.byId.get(item.id);
        if (old) {
          // counts can render a moment after the card; keep the freshest numbers
          for (const k of ['views', 'likes', 'comments', 'shares']) if (item[k] != null && (old[k] == null || item[k] > old[k])) old[k] = item[k];
          old.total = (old.likes || 0) + (old.comments || 0) + (old.shares || 0);
          old.engagement = old.views ? old.total / old.views : null;
          if (!old.thumb && item.thumb) { old.thumb = item.thumb; old.coverUrl = item.coverUrl; old.kind = item.kind; }
          continue;
        }
        s.byId.set(item.id, item);
        s.items.push(item);
        added++;
      }
      stale = added ? 0 : stale + 1;
      if (s.items.some((i) => i.views != null)) setLinkedInMode(LI_IMPRESSIONS); // your own profile
      if (s === state) { render(); setStatus(`Loading… ${s.items.length} (scrolling the page)`); }
      const sc = P.scroller();
      if (sc) sc.scrollTop = sc.scrollHeight;
      else window.scrollTo(0, document.documentElement.scrollHeight);
      await sleep(2500 + Math.random() * 2000); // give the next batch time to load and keep the load light
    }
    s.more = s.abort;
    if (s === state) setStatus(s.abort ? `Stopped · ${s.items.length} ${P.unit}` : `All loaded · ${s.items.length} ${P.unit}`);
  }

  // =====================================================================
  // Media helpers and background bridge
  // =====================================================================
  async function fetchBytes(url, credentials) {
    const r = await origFetch(url, credentials ? { credentials: 'include' } : undefined);
    if (!r.ok) throw new Error(`Dosya indirilemedi (${r.status})`);
    return { bytes: new Uint8Array(await r.arrayBuffer()), mime: (r.headers.get('content-type') || '').split(';')[0] };
  }
  const needsCookies = () => P.id === 'tiktok'; // TikTok's CDN wants the tiktok.com cookies

  function toB64(bytes) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result).slice(String(fr.result).indexOf(',') + 1));
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(new Blob([bytes]));
    });
  }

  const waiters = new Map();
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.data?.__rs !== 'res') return;
    const w = waiters.get(e.data.id);
    if (w) { waiters.delete(e.data.id); w(e.data.resp || { ok: false, error: 'Empty response' }); }
  });
  function callBackground(payload, timeoutMs) {
    return new Promise((resolve) => {
      const id = 'rs' + Date.now() + Math.random().toString(36).slice(2);
      waiters.set(id, resolve);
      window.postMessage({ __rs: 'req', id, payload }, location.origin);
      setTimeout(() => {
        if (waiters.has(id)) { waiters.delete(id); resolve({ ok: false, error: 'Timed out (is the extension loaded?)' }); }
      }, timeoutMs);
    });
  }

  async function imagePayload(url) {
    if (!url) return null;
    const { bytes, mime } = await fetchBytes(url, needsCookies());
    return { b64: await toB64(bytes), mime: /^image\//.test(mime) ? mime : 'image/jpeg' };
  }

  // WebVTT -> plain text (drops timestamps, cue numbers and repeated lines)
  function vttToText(vtt) {
    const lines = vtt.replace(/\r/g, '').split('\n');
    const out = [];
    for (const l of lines) {
      const s = l.trim();
      if (!s || s === 'WEBVTT' || /^\d+$/.test(s) || s.includes('-->') || /^(NOTE|STYLE|REGION)\b/.test(s)) continue;
      const clean = s.replace(/<[^>]+>/g, '');
      if (out[out.length - 1] !== clean) out.push(clean);
    }
    return out.join(' ').replace(/\s+/g, ' ').trim();
  }

  async function transcriptFor(item, d) {
    if (d.subtitleUrl) {
      try {
        const r = await origFetch(d.subtitleUrl, { credentials: 'include' });
        if (r.ok) {
          const text = vttToText(await r.text());
          if (text) return { ok: true, text, source: 'platform' };
        }
      } catch {}
    }
    if (!d.audio) return d.hasAudio === false || item.kind !== 'video' ? { ok: true, text: '' } : { ok: false, error: 'No audio found' };
    const { bytes } = await fetchBytes(d.audio.url, needsCookies());
    if (bytes.length > MAX_TRANSCRIBE_BYTES) return { ok: false, error: 'Video is too long for the 25 MB limit' };
    return callBackground({ type: 'transcribe', audio: { b64: await toB64(bytes), mime: d.audio.mime } }, 300000);
  }

  // =====================================================================
  // Exports
  // =====================================================================
  function scoped() {
    const n = +ui.scope.value;
    const list = sortedList();
    return n ? list.slice(0, n) : list;
  }

  function saveBlob(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  const fileTag = () => `${P.id}-${state.username}`;
  const pad = (n) => String(n).padStart(3, '0');
  const baseName = (i, idx) => `${pad(idx + 1)}_${score(i) != null ? fmt.format(score(i)) : 'na'}_${i.code}`;
  const csvLine = (r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',');

  function exportCsv() {
    const list = scoped();
    // shares = reposts on X, saves = bookmarks on X; quotes only on X
    const rows = [['rank', 'platform', 'username', 'url', 'type', 'views', 'likes', 'comments', 'shares', 'saves', 'quotes', 'engagement_rate', 'date', 'duration_sec', 'cover_text', 'first_frame_text', 'caption', 'transcript']];
    list.forEach((i, idx) => {
      rows.push([
        idx + 1, P.id, i.username, i.url, i.kind,
        i.views, i.likes, i.comments, i.shares, i.saves, i.quotes,
        i.engagement != null ? i.engagement.toFixed(4) : '',
        i.date ? new Date(i.date * 1000).toISOString().slice(0, 10) : '',
        i.duration != null ? Math.round(i.duration) : '',
        i.coverText, i.firstFrameText, i.caption, i.transcript
      ]);
    });
    saveBlob(new Blob(['﻿' + rows.map(csvLine).join('\n')], { type: 'text/csv;charset=utf-8' }), `${fileTag()}-${ui.sort.value}.csv`);
  }

  async function runExport(fn) {
    const s = state;
    if (s.loading || s.busy || (!tpl && P.mode !== 'dom')) return; // LinkedIn reads the page, no request template
    const list = scoped();
    if (!list.length) return;
    s.busy = true; s.abort = false;
    syncButtons();
    try {
      await fn(s, list);
    } catch (e) {
      setStatus('⚠ ' + e.message);
    } finally {
      s.busy = false;
      syncButtons();
    }
  }

  const downloadVideos = () => runExport(async (s, all) => {
    const list = all.filter((i) => i.kind === 'video');
    if (!list.length) { setStatus('No videos in this list'); return; }
    let failed = 0, part = 0, files = [], bytesInZip = 0;
    const flush = () => {
      if (!files.length) return;
      part++;
      setStatus('Building zip…');
      saveBlob(makeZip(files), `${fileTag()}-videos-${ui.sort.value}-part${part}.zip`);
      files = []; bytesInZip = 0;
    };
    for (let k = 0; k < list.length && !s.abort; k++) {
      const i = list[k];
      setStatus(`Downloading video ${k + 1}/${list.length}…`);
      try {
        const d = await P.details(tpl, i);
        if (!d?.videoUrl) { failed++; continue; }
        const { bytes } = await fetchBytes(d.videoUrl, needsCookies());
        if (bytesInZip && bytesInZip + bytes.length > ZIP_MAX_BYTES) flush();
        const base = baseName(i, all.indexOf(i));
        files.push({ name: `${base}.mp4`, data: bytes });
        bytesInZip += bytes.length;
        if (i.transcript || i.caption) {
          const txt = [i.url, '', i.caption ? `Caption:\n${i.caption}\n` : '', i.transcript ? `Transcript:\n${i.transcript}` : ''].join('\n');
          files.push({ name: `${base}.txt`, data: new TextEncoder().encode(txt) });
        }
      } catch (e) {
        if (/429/.test(e.message)) { flush(); throw e; }
        failed++;
      }
      await sleep(200 + Math.random() * 300);
    }
    flush();
    setStatus((s.abort ? 'Stopped' : 'Videos downloaded') + (part > 1 ? ` · ${part} zips` : '') + (failed ? ` · ${failed} failed` : ''));
  });

  const exportTranscripts = () => runExport(async (s, list) => {
    const todo = list.filter((i) => i.transcript == null);
    let processed = list.length - todo.length;
    let failed = 0, fromPlatform = 0;
    let lastErr = '';
    const pending = new Set();
    const progress = () => setStatus(`Transcript ${processed}/${list.length}…`);
    progress();
    try {
      for (const i of todo) {
        if (s.abort) break;
        if (i.kind !== 'video') { i.transcript = ''; processed++; progress(); continue; } // nothing to listen to
        let d;
        try {
          d = await P.details(tpl, i);
        } catch (e) {
          if (/429/.test(e.message)) throw e;
          failed++; processed++; lastErr = e.message; progress();
          continue;
        }
        // site requests stay sequential; downloads + OpenAI run up to 3 at a time
        while (pending.size >= 3) await Promise.race(pending);
        const p = transcriptFor(i, d)
          .then((r) => {
            if (r.ok) { i.transcript = r.text; if (r.source === 'platform') fromPlatform++; }
            else {
              failed++; lastErr = r.error || 'error';
              if (/OpenAI (401|429)/.test(lastErr)) s.abort = true; // bad key or out of quota: stop
            }
          })
          .catch((e) => { failed++; lastErr = e.message; })
          .finally(() => { processed++; progress(); pending.delete(p); });
        pending.add(p);
      }
    } finally {
      await Promise.all(pending);
    }
    const done = list.filter((i) => i.transcript != null);
    if (done.length) {
      setStatus('Building file…');
      saveBlob(new Blob([transcriptsMarkdown(list)], { type: 'text/markdown;charset=utf-8' }), `${fileTag()}-transcripts-${ui.sort.value}.md`);
    }
    setStatus(
      (s.abort ? 'Stopped' : 'Transcripts downloaded') +
      ` · ${done.length}/${list.length}` +
      (fromPlatform ? ` · ${fromPlatform} from ${P.label} captions` : '') +
      (failed ? ` · ${failed} errors (${lastErr.slice(0, 120)})` : '')
    );
  });

  function statsLine(i) {
    const f = (v) => (v != null ? fmt.format(v) : '–');
    if (P.id === 'x') return `Likes ${f(i.likes)} · Reposts ${f(i.shares)} · Replies ${f(i.comments)} · Bookmarks ${f(i.saves)}`;
    if (P.id === 'tiktok') return `Likes ${f(i.likes)} · Comments ${f(i.comments)} · Shares ${f(i.shares)} · Saves ${f(i.saves)}`;
    if (P.id === 'linkedin') return (i.views != null ? `Impressions ${f(i.views)} · ` : '') + `Reactions ${f(i.likes)} · Comments ${f(i.comments)} · Reposts ${f(i.shares)}`;
    return `Likes ${f(i.likes)} · Comments ${f(i.comments)}`;
  }

  function transcriptsMarkdown(list) {
    const sortName = ui.sort.options[ui.sort.selectedIndex].text;
    const out = [
      `# ${P.label} @${state.username} transcripts`,
      '',
      `Sorted by: ${sortName} ${state.desc ? '↓' : '↑'} · ${list.length} ${P.unit} · ${new Date().toISOString().slice(0, 10)}`,
      ''
    ];
    list.forEach((i, idx) => {
      out.push(`## ${idx + 1}. ${score(i) != null ? fmt.format(score(i)) : '–'} ${P.primaryLabel} · ${fmtDate(i.date)}`);
      out.push('');
      out.push(i.url);
      out.push(
        statsLine(i) +
        (i.engagement != null ? ` · Engagement ${(i.engagement * 100).toFixed(1)}%` : '') +
        (i.duration != null ? ` · ${Math.round(i.duration)}s` : '')
      );
      out.push('');
      if (i.coverText || i.firstFrameText) {
        if (i.coverText) out.push(`**Cover text:** ${i.coverText}`);
        if (i.firstFrameText && i.firstFrameText !== i.coverText) out.push(`**${P.firstFrameLabel} text:** ${i.firstFrameText}`);
        out.push('');
      }
      if (i.caption) out.push(P.textFirst ? '**Text:**' : '**Caption:**', '', i.caption, '');
      if (i.kind === 'video') out.push('**Transcript:**', '', i.transcript == null ? '_(not available)_' : i.transcript || '_(no speech)_', '');
    });
    return out.join('\n');
  }

  // ---------- Hooks: cover + first frame + on-screen text, side by side ----------
  function firstSentence(text) {
    if (!text) return '';
    const m = text.match(/^.*?[.!?…](\s|$)/);
    const s = (m ? m[0] : text).trim();
    return s.length > 180 ? s.slice(0, 177) + '…' : s;
  }
  const firstLine = (t) => (t || '').split('\n').map((l) => l.trim()).find(Boolean) || '';

  const exportHooks = () => runExport(async (s, list) => {
    const files = [];
    const cards = [];
    const pending = new Set();
    let failed = 0, lastErr = '';
    try {
      for (let idx = 0; idx < list.length && !s.abort; idx++) {
        const i = list[idx];
        setStatus(`Hook ${idx + 1}/${list.length}…`);
        const base = baseName(i, idx);
        const card = { i, rank: idx + 1, cover: null, first: null };
        let d = null;
        try {
          d = await P.details(tpl, i);
        } catch (e) {
          if (/429/.test(e.message)) throw e;
          lastErr = e.message;
        }
        let coverImg = null, firstImg = null;
        try {
          if (i.coverUrl) {
            coverImg = await fetchBytes(i.coverUrl, needsCookies());
            files.push({ name: `covers/${base}.jpg`, data: coverImg.bytes });
            card.cover = `covers/${base}.jpg`;
          }
          if (d?.firstFrameUrl) {
            firstImg = await fetchBytes(d.firstFrameUrl, needsCookies());
            files.push({ name: `first-frames/${base}.jpg`, data: firstImg.bytes });
            card.first = `first-frames/${base}.jpg`;
          }
        } catch (e) {
          failed++; lastErr = e.message;
        }
        cards.push(card);
        // read on-screen text with OpenAI (up to 4 at a time); skip if already done
        if (i.coverText == null && (coverImg || firstImg)) {
          while (pending.size >= 4) await Promise.race(pending);
          const toImg = async (b) => (b ? { b64: await toB64(b.bytes), mime: /^image\//.test(b.mime) ? b.mime : 'image/jpeg' } : null);
          const p = (async () => callBackground({ type: 'ocr', cover: await toImg(coverImg), first: await toImg(firstImg) }, 90000))()
            .then((r) => {
              if (r.ok) { i.coverText = r.cover_text; i.firstFrameText = r.first_frame_text; }
              else {
                failed++; lastErr = r.error || 'error';
                if (/OpenAI (401|429)/.test(lastErr)) s.abort = true;
              }
            })
            .catch((e) => { failed++; lastErr = e.message; })
            .finally(() => pending.delete(p));
          pending.add(p);
        }
        await sleep(150 + Math.random() * 250);
      }
      setStatus('Reading on-screen text…');
    } finally {
      await Promise.all(pending);
    }
    if (cards.length) {
      setStatus('Building zip…');
      files.push({ name: 'hooks.html', data: new TextEncoder().encode(hooksHtml(cards)) });
      files.push({ name: 'hooks.csv', data: new TextEncoder().encode('﻿' + hooksCsv(cards)) });
      saveBlob(makeZip(files), `${fileTag()}-hooks-${ui.sort.value}.zip`);
    }
    setStatus(
      (s.abort ? 'Stopped' : 'Hook pack downloaded') +
      ` · ${cards.length} ${P.unit}` +
      (failed ? ` · ${failed} errors (${lastErr.slice(0, 120)})` : '')
    );
  });

  function hooksCsv(cards) {
    const rows = [['rank', 'platform', 'url', 'type', metricName(), 'date', 'cover_text', 'first_frame_text', 'text_hook', 'spoken_hook', 'caption_first_line', 'cover_file', 'first_frame_file']];
    for (const c of cards) {
      const i = c.i;
      rows.push([
        c.rank, P.id, i.url, i.kind, score(i),
        i.date ? new Date(i.date * 1000).toISOString().slice(0, 10) : '',
        i.coverText, i.firstFrameText,
        P.textFirst ? firstLine(i.text) : '',
        firstSentence(i.transcript),
        firstLine(i.caption),
        c.cover, c.first
      ]);
    }
    return rows.map(csvLine).join('\n');
  }

  function esc(t) {
    return String(t ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function hooksHtml(cards) {
    const med = median(state.items.map(score));
    const sortName = ui.sort.options[ui.sort.selectedIndex].text;
    const row = (label, text, cls = '') => (text ? `<div class="row ${cls}"><span>${esc(label)}</span>${esc(text)}</div>` : '');
    const body = cards.map((c) => {
      const i = c.i;
      const ratio = med && score(i) ? score(i) / med : 0;
      const sameText = i.firstFrameText && i.firstFrameText === i.coverText;
      const imgs = c.cover || c.first
        ? `<div class="imgs${c.first ? '' : ' one'}">
            ${c.cover ? `<figure><img src="${esc(c.cover)}" loading="lazy"><figcaption>${P.textFirst ? 'Image' : 'Cover'}</figcaption></figure>` : ''}
            ${c.first ? `<figure><img src="${esc(c.first)}" loading="lazy"><figcaption>${esc(P.firstFrameLabel)}</figcaption></figure>` : ''}
          </div>`
        : `<div class="textpost">${esc(i.text || i.caption || '')}</div>`;
      return `
      <article>
        ${imgs}
        <div class="head">
          <b>#${c.rank}</b> · <b>${score(i) != null ? fmt.format(score(i)) : '–'}</b> ${P.primaryLabel}
          ${ratio >= 2 ? `<em>${ratio.toFixed(1)}x</em>` : ''}
          <div class="sub">${esc(fmtDate(i.date))}${i.duration != null ? ' · ' + Math.round(i.duration) + 's' : ''}
          · ${esc(statsLine(i))} · <a href="${esc(i.url)}" target="_blank" rel="noopener">open ↗</a></div>
        </div>
        ${row(sameText ? 'On-screen text' : P.textFirst ? 'Text in image' : 'Cover text', i.coverText)}
        ${sameText ? '' : row(`${P.firstFrameLabel} text`, i.firstFrameText)}
        ${P.textFirst && (c.cover || c.first) ? row('Text hook', firstLine(i.text)) : ''}
        ${row('Spoken hook', firstSentence(i.transcript))}
        ${P.textFirst ? '' : row('Caption', firstLine(i.caption), 'cap')}
      </article>`;
    }).join('');
    const ratio = P.textFirst ? '1 / 1' : '9 / 16';
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(P.label)} @${esc(state.username)} · hooks</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 28px; background: #0d0d0d; color: #e8e8e8; font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  h1 { margin: 0 0 4px; font-size: 22px; }
  .meta { color: #888; margin-bottom: 24px; }
  main { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 18px; }
  article { background: #161616; border: 1px solid #242424; border-radius: 12px; padding: 10px; }
  .imgs { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
  .imgs.one { grid-template-columns: 1fr; }
  figure { margin: 0; }
  figure img { width: 100%; aspect-ratio: ${ratio}; object-fit: cover; border-radius: 8px; display: block; background: #222; }
  .imgs.one figure img { aspect-ratio: ${P.id === 'x' ? '16 / 9' : P.id === 'linkedin' ? 'auto' : '9 / 16'}; ${P.id === 'x' ? '' : 'max-height: 420px;'} ${P.id === 'linkedin' ? 'object-fit: contain;' : ''} }
  figcaption { font-size: 11px; color: #777; text-align: center; margin-top: 3px; }
  .textpost { background: #1f1f1f; border-radius: 8px; padding: 14px; font-size: 15px; white-space: pre-wrap; max-height: 260px; overflow: hidden; }
  .head { margin: 10px 2px 6px; font-size: 15px; }
  .head em { font-style: normal; background: #ff4d2e; color: #fff; font-size: 12px; font-weight: 700; padding: 1px 6px; border-radius: 5px; margin-left: 4px; }
  .sub { font-size: 12px; color: #999; }
  .sub a { color: #9bc1ff; }
  .row { margin: 6px 2px 0; font-size: 13px; }
  .row span { display: block; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: #777; }
  .row.cap { display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; color: #bbb; }
</style></head>
<body>
<h1>${esc(P.label)} @${esc(state.username)} · hooks</h1>
<div class="meta">${esc(sortName)} ${state.desc ? '↓' : '↑'} · ${cards.length} ${P.unit} · median ${P.primaryLabel} ${fmt.format(med)} · ${new Date().toISOString().slice(0, 10)}</div>
<main>${body}
</main>
</body></html>`;
  }

  // ---------- Writing style -> prompt (X) ----------
  const EMOJI = /\p{Extended_Pictographic}/gu;
  function quantile(sorted, q) {
    if (!sorted.length) return 0;
    const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
    return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo));
  }
  const pct = (n, d) => (d ? Math.round((n / d) * 100) : 0);

  // Plain numbers about how the author writes, so the model's claims are grounded.
  function styleStats(items) {
    const posts = items.filter((i) => (i.text || '').trim());
    const describe = (list) => {
      const texts = list.map((i) => i.text.trim());
      const lens = texts.map((t) => t.length).sort((a, b) => a - b);
      const words = texts.map((t) => t.split(/\s+/).filter(Boolean).length).sort((a, b) => a - b);
      const paras = texts.map((t) => t.split(/\n\s*\n/).filter((p) => p.trim()).length);
      const emojiPosts = texts.filter((t) => (t.match(EMOJI) || []).length).length;
      return {
        posts: list.length,
        median_chars: quantile(lens, 0.5), p25_chars: quantile(lens, 0.25), p75_chars: quantile(lens, 0.75),
        median_words: quantile(words, 0.5),
        one_liners_pct: pct(texts.filter((t) => !t.includes('\n')).length, texts.length),
        avg_paragraphs: texts.length ? +(paras.reduce((a, b) => a + b, 0) / texts.length).toFixed(1) : 0,
        with_emoji_pct: pct(emojiPosts, texts.length),
        questions_pct: pct(texts.filter((t) => t.includes('?')).length, texts.length),
        ends_with_question_pct: pct(texts.filter((t) => /\?\s*$/.test(t)).length, texts.length),
        lists_pct: pct(texts.filter((t) => /^\s*([-•*]|\d+[.)])\s/m.test(t)).length, texts.length),
        mentions_pct: pct(texts.filter((t) => /(^|\s)@\w/.test(t)).length, texts.length),
        hashtags_pct: pct(texts.filter((t) => /(^|\s)#\w/.test(t)).length, texts.length),
        links_pct: pct(texts.filter((t) => /https?:\/\//.test(t)).length, texts.length),
        starts_lowercase_pct: pct(texts.filter((t) => /^[a-zçğıöşü]/.test(t)).length, texts.length),
        ends_with_period_pct: pct(texts.filter((t) => /\.\s*$/.test(t)).length, texts.length),
        type_mix: list.reduce((a, i) => ((a[i.kind] = (a[i.kind] || 0) + 1), a), {}),
        [`median_${metricName()}`]: quantile(list.map((i) => score(i) || 0).sort((a, b) => a - b), 0.5)
      };
    };
    const byViews = [...posts].sort((a, b) => (score(b) || 0) - (score(a) || 0));
    const cut = Math.max(1, Math.ceil(byViews.length / 4));
    const emojiCount = {};
    const openers = {};
    for (const i of posts) {
      for (const e of i.text.match(EMOJI) || []) emojiCount[e] = (emojiCount[e] || 0) + 1;
      const first = i.text.trim().split(/\s+/).slice(0, 2).join(' ').toLowerCase();
      if (first) openers[first] = (openers[first] || 0) + 1;
    }
    const top = (o, n) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n).filter(([, c]) => c > 1).map(([k, c]) => `${k} (${c})`);
    return {
      account: '@' + state.username,
      date_range: posts.length ? [Math.min(...posts.map((i) => i.date)), Math.max(...posts.map((i) => i.date))].map((d) => new Date(d * 1000).toISOString().slice(0, 10)) : [],
      all: describe(posts),
      ranked_by: metricName(),
      top_25pct: describe(byViews.slice(0, cut)),
      rest: describe(byViews.slice(cut)),
      most_used_emoji: top(emojiCount, 8),
      most_common_openers: top(openers, 10)
    };
  }

  // Posts ranked by views, each tagged with how it did against the median; capped in size.
  function styleCorpus(items, maxChars = 90000) {
    const posts = items.filter((i) => (i.text || '').trim()).sort((a, b) => (score(b) || 0) - (score(a) || 0));
    const med = median(posts.map(score)) || 1;
    const lines = [];
    let total = 0;
    posts.forEach((i, idx) => {
      const text = i.text.trim().slice(0, 1500).replace(/\r?\n/g, '⏎');
      const v = score(i);
      const line = `[#${idx + 1} | ${v ?? '?'} ${metricName()} | ${v ? (v / med).toFixed(1) : '?'}x | ${i.kind} | ${new Date(i.date * 1000).toISOString().slice(0, 10)}] ${text}`;
      if (total + line.length > maxChars) return;
      lines.push(line);
      total += line.length + 1;
    });
    return { corpus: lines.join('\n'), used: lines.length, total: posts.length };
  }

  function showSheet(box) {
    ui.sheet.replaceChildren(box);
    ui.sheet.hidden = false;
    ui.sheet.querySelector('.sclose')?.addEventListener('click', () => { ui.sheet.hidden = true; });
  }
  const sheetButtons = (...btns) => h('div', { class: 'sbtns' }, ...btns);

  function openStyle() {
    if (state.loading || state.busy) return;
    const posts = sortedList().filter((i) => (i.text || '').trim());
    if (!posts.length) return;
    if (state.stylePrompt) return showStyleResult();
    const few = posts.length < 30;
    const lang = h('select', { class: 'slang' }, h('option', { value: 'en' }, 'English'), h('option', { value: 'tr' }, 'Turkish'));
    const go = h('button', { class: 'sgo start' }, 'Generate');
    showSheet(h('div', { class: 'sbox' },
      h('h3', {}, 'Turn this writing style into a prompt'),
      h('p', {}, h('b', {}, String(posts.length)),
        ` posts matching the current filter will be analyzed (most ${P.primaryLabel} first). Stats are computed here in the browser; the texts go to OpenAI (gpt-6.2-sol). Takes about 30-90 seconds.`),
      few ? h('p', { class: 'warn' }, 'Fewer than 30 posts, so the result may be weak. Load more posts with "Load & sort" first.') : null,
      h('label', {}, 'Prompt language ', lang),
      sheetButtons(go, h('button', { class: 'sclose' }, 'Cancel'))));
    go.addEventListener('click', () => runStyle(lang.value));
  }

  async function runStyle(lang) {
    const s = state;
    const posts = sortedList();
    const { corpus, used, total } = styleCorpus(posts);
    const stats = styleStats(posts);
    s.busy = true;
    syncButtons();
    showSheet(h('div', { class: 'sbox' },
      h('h3', {}, 'Analyzing…'),
      h('p', {}, 'Reading the posts and extracting the writing style. You can close this; the result will show up here when it is done.'),
      sheetButtons(h('button', { class: 'sclose' }, 'Hide'))));
    setStatus('Analyzing writing style…');
    try {
      const r = await callBackground({ type: 'style', platform: P.label, metric: metricName(), username: s.username, lang, stats: JSON.stringify(stats), corpus }, 300000);
      if (!r.ok) throw new Error(r.error || 'error');
      const header = [
        `<!-- ${P.label} @${s.username} writing style · from ${used}/${total} posts · ${new Date().toISOString().slice(0, 10)} · ${r.model} -->`,
        ''
      ].join('\n');
      s.stylePrompt = header + r.text;
      s.styleLang = lang;
      setStatus(`Writing style ready · ${used} posts`);
      if (s === state) showStyleResult();
    } catch (e) {
      setStatus('⚠ ' + e.message);
      if (s === state) showSheet(h('div', { class: 'sbox' }, h('h3', {}, 'Something went wrong'), h('p', {}, e.message), sheetButtons(h('button', { class: 'sclose' }, 'Close'))));
    } finally {
      s.busy = false;
      syncButtons();
    }
  }

  function showStyleResult() {
    const ta = h('textarea', { class: 'sout', readonly: '' });
    const copy = h('button', { class: 'scopy start' }, 'Copy');
    const dl = h('button', { class: 'sdl' }, 'Download (.md)');
    showSheet(h('div', { class: 'sbox wide' },
      h('h3', {}, `@${state.username} · writing style prompt`),
      ta,
      sheetButtons(copy, dl, h('button', { class: 'sredo' }, 'Regenerate'), h('button', { class: 'sclose' }, 'Close'))));
    ta.value = state.stylePrompt;
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(state.stylePrompt); }
      catch { ta.focus(); ta.select(); try { document.execCommand('copy'); } catch {} }
      copy.textContent = 'Copied ✓';
    });
    dl.addEventListener('click', () => {
      saveBlob(new Blob([state.stylePrompt], { type: 'text/markdown;charset=utf-8' }), `${fileTag()}-style-prompt.md`);
    });
    ui.sheet.querySelector('.sredo').addEventListener('click', () => { state.stylePrompt = null; openStyle(); });
  }

  // Minimal ZIP writer (store, no compression: mp4 is already compressed)
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function makeZip(files) {
    const enc = new TextEncoder();
    const parts = [], central = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name);
      const crc = crc32(f.data);
      const size = f.data.length;
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true);
      lh.setUint16(4, 20, true);
      lh.setUint16(12, 0x21, true); // 1980-01-01
      lh.setUint32(14, crc, true);
      lh.setUint32(18, size, true);
      lh.setUint32(22, size, true);
      lh.setUint16(26, name.length, true);
      parts.push(lh, name, f.data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true);
      ch.setUint16(4, 20, true);
      ch.setUint16(6, 20, true);
      ch.setUint16(14, 0x21, true);
      ch.setUint32(16, crc, true);
      ch.setUint32(20, size, true);
      ch.setUint32(24, size, true);
      ch.setUint16(28, name.length, true);
      ch.setUint32(42, offset, true);
      central.push(ch, name);
      offset += 30 + name.length + size;
    }
    const cdSize = central.reduce((a, p) => a + p.byteLength, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true);
    end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end], { type: 'application/zip' });
  }

  // =====================================================================
  // UI
  // =====================================================================
  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    [hidden] { display: none !important; }
    .fab {
      position: fixed; right: 20px; bottom: 84px; z-index: 2147483646;
      background: #111; color: #fff; border: 1px solid #333; border-radius: 999px;
      padding: 8px 16px 8px 10px; font-size: 14px; font-weight: 600; cursor: pointer;
      box-shadow: 0 4px 16px rgba(0,0,0,.25); display: flex; align-items: center; gap: 8px;
    }
    .mark { width: 22px; height: 22px; flex: none; display: block; }
    .title .mark { align-self: center; }
    .brand { color: #777; font-size: 12px; font-weight: 600; letter-spacing: .02em; }
    .fab:hover { background: #222; }
    .overlay {
      position: fixed; inset: 0; z-index: 2147483647; background: rgba(0,0,0,.6);
      display: flex; align-items: center; justify-content: center;
    }
    .panel {
      width: min(1280px, 96vw); height: 92vh; background: #0f0f0f; color: #eee;
      border-radius: 14px; border: 1px solid #2a2a2a; display: flex; flex-direction: column; overflow: hidden;
      position: relative;
    }
    .sheet {
      position: absolute; inset: 0; background: rgba(10,10,10,.92); display: flex; align-items: center; justify-content: center; z-index: 5;
    }
    .sbox { background: #161616; border: 1px solid #2a2a2a; border-radius: 12px; padding: 20px; width: min(520px, 90%); font-size: 14px; line-height: 1.5; }
    .sbox.wide { width: min(980px, 94%); height: 84%; display: flex; flex-direction: column; }
    .sbox h3 { margin: 0 0 10px; font-size: 16px; }
    .sbox p { color: #bbb; margin: 0 0 12px; }
    .sbox .warn { color: #ffb36b; }
    .sbtns { display: flex; gap: 8px; margin-top: 14px; flex-wrap: wrap; }
    .sout {
      flex: 1; width: 100%; resize: none; background: #0d0d0d; color: #e8e8e8; border: 1px solid #2a2a2a; border-radius: 8px;
      padding: 14px; font: 13px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap;
    }
    .bar {
      display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between;
      padding: 12px 16px; border-bottom: 1px solid #222;
    }
    .title { display: flex; gap: 10px; align-items: baseline; font-size: 15px; }
    .title > .mark, .title > .brand { align-self: center; }
    .status { color: #999; font-size: 13px; }
    .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; font-size: 13px; }
    label { color: #aaa; display: flex; gap: 6px; align-items: center; }
    select, button {
      background: #1c1c1c; color: #eee; border: 1px solid #333; border-radius: 8px;
      padding: 6px 10px; font-size: 13px; cursor: pointer;
    }
    button:hover, select:hover { border-color: #555; }
    button:disabled { opacity: .4; cursor: default; }
    .start { background: #fff; color: #000; border-color: #fff; font-weight: 600; }
    .stop { border-color: #a33; color: #f88; }
    .exportbar {
      display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between;
      padding: 8px 16px; font-size: 12px; color: #888; border-bottom: 1px solid #1a1a1a;
    }
    .exports { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .grid {
      flex: 1; min-height: 0; overflow-y: auto; padding: 14px 16px;
      display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 12px; align-content: start;
    }
    .card {
      position: relative; display: block; border-radius: 10px; overflow: hidden;
      background: #1a1a1a; color: #fff; text-decoration: none;
    }
    .card img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
    .card .txt {
      position: absolute; top: 0; left: 0; right: 0; bottom: 78px; padding: 34px 10px 0; font-size: 13px; line-height: 1.4; color: #ddd;
      overflow: hidden; white-space: pre-wrap; word-break: break-word;
      -webkit-mask-image: linear-gradient(#000 75%, transparent); mask-image: linear-gradient(#000 75%, transparent);
    }
    .rank, .badge, .kind {
      position: absolute; top: 8px; font-size: 12px; font-weight: 700; padding: 3px 7px; border-radius: 6px;
    }
    .rank { left: 8px; background: rgba(0,0,0,.65); }
    .badge { right: 8px; background: #ff4d2e; }
    .kind { right: 8px; top: auto; bottom: 58px; background: rgba(0,0,0,.65); font-weight: 600; font-size: 11px; }
    .info {
      position: absolute; left: 0; right: 0; bottom: 0; padding: 28px 8px 8px;
      background: linear-gradient(transparent, rgba(0,0,0,.85)); font-size: 12px; line-height: 1.5;
    }
    .views { font-size: 16px; font-weight: 700; }
    .meta { color: #bbb; }
    .empty { color: #777; padding: 60px 20px; text-align: center; grid-column: 1 / -1; line-height: 1.6; }
  `;

  // tiny element builder: h('div', { class: 'x', hidden: '' }, 'text', childNode, ...)
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') el.className = v;
      else el.setAttribute(k, v);
    }
    for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
    return el;
  }

  // The Social Sorter mark (same as icons/logo.svg), drawn with DOM calls so no page policy strips it.
  function logoMark() {
    const NS = 'http://www.w3.org/2000/svg';
    const el = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
    const gid = 'ssg' + Math.random().toString(36).slice(2, 8);
    const svg = el('svg', { viewBox: '0 0 128 128', class: 'mark', 'aria-hidden': 'true' });
    const grad = el('linearGradient', { id: gid, x1: '0', y1: '0', x2: '1', y2: '1' });
    [['0', '#FF4D6D'], ['0.55', '#C13CFF'], ['1', '#5B5BFF']].forEach(([o, c]) => grad.append(el('stop', { offset: o, 'stop-color': c })));
    const defs = el('defs', {}); defs.append(grad);
    svg.append(defs, el('rect', { width: '128', height: '128', rx: '30', fill: `url(#${gid})` }));
    [[24, 26, 74, 1], [47, 46, 54, 0.88], [70, 62, 38, 0.74], [93, 78, 22, 0.6]].forEach(([x, y, hgt, op]) =>
      svg.append(el('rect', { x, y, width: '16', height: hgt, rx: '5', fill: '#fff', 'fill-opacity': op })));
    svg.append(el('path', { d: 'M96 22 C97.6 33 99 34.4 110 36 C99 37.6 97.6 39 96 50 C94.4 39 93 37.6 82 36 C93 34.4 94.4 33 96 22 Z', fill: '#FFE066' }));
    return svg;
  }

  const ui = {};
  function buildUI() {
    // a closed shadow root keeps the page's CSS and scripts away from the panel
    const host = document.createElement('div');
    document.documentElement.appendChild(host);
    const root = host.attachShadow({ mode: 'closed' });
    // Built element by element, never with innerHTML: LinkedIn's Trusted Types "default" policy sanitises
    // innerHTML and silently drops <style>, <select>, <option>, <label> and <textarea>.
    try {
      const sheet = new CSSStyleSheet(); // constructed sheets aren't blocked by a strict style-src either
      sheet.replaceSync(CSS);
      root.adoptedStyleSheets = [sheet];
    } catch {
      root.append(h('style', {}, CSS));
    }
    const opt = (value, text, selected) => h('option', selected ? { value, selected: '' } : { value }, text);
    root.append(
      h('button', { class: 'fab', hidden: '' }, logoMark(), 'Sort'),
      h('div', { class: 'overlay', hidden: '' },
        h('div', { class: 'panel' },
          h('div', { class: 'bar' },
            h('div', { class: 'title' }, logoMark(), h('span', { class: 'brand' }, 'Social Sorter'), h('strong', { class: 'user' }), h('span', { class: 'status' })),
            h('div', { class: 'controls' },
              h('button', { class: 'start' }, 'Load & sort'),
              h('button', { class: 'stop', hidden: '' }, 'Stop'),
              h('label', {}, 'Sort by ', h('select', { class: 'sort' }, ...P.sortKeys.map(([v, l]) => opt(v, l)))),
              h('button', { class: 'order', title: 'Reverse order' }, '↓ High to low'),
              h('label', { class: 'kindwrap' }, 'Type ',
                h('select', { class: 'kindsel' }, opt('', 'All'), opt('video', 'Video'), opt('image', 'Image'), ...(P.id === 'tiktok' ? [] : [opt('text', 'Text')]))),
              h('label', {}, 'Period ',
                h('select', { class: 'period' }, opt('0', 'All time'), opt('7', 'Last 7 days'), opt('30', 'Last 30 days'), opt('90', 'Last 90 days'), opt('365', 'Last year'))),
              h('button', { class: 'close', title: 'Close' }, '✕'))),
          h('div', { class: 'exportbar' },
            h('span', { class: 'stats' }),
            h('div', { class: 'exports' },
              h('label', {}, 'Export ',
                h('select', { class: 'scope' }, opt('10', 'Top 10'), opt('25', 'Top 25', true), opt('50', 'Top 50'), opt('100', 'Top 100'), opt('0', 'All'))),
              h('button', { class: 'csv' }, 'List (CSV)'),
              h('button', { class: 'videos' }, 'Videos (zip)'),
              h('button', { class: 'transcripts' }, 'Transcripts'),
              h('button', { class: 'hooks' }, 'Hooks (zip)'),
              h('button', { class: 'style', hidden: '' }, 'Writing style → prompt'))),
          h('div', { class: 'grid' }),
          h('div', { class: 'sheet', hidden: '' }))));
    for (const k of ['fab', 'overlay', 'user', 'status', 'start', 'stop', 'sort', 'order', 'kindwrap', 'kindsel', 'period', 'close', 'stats', 'scope', 'csv', 'videos', 'transcripts', 'hooks', 'style', 'sheet', 'grid']) {
      ui[k] = root.querySelector('.' + k);
    }
    ui.kindwrap.hidden = !P.kinds;

    ui.fab.addEventListener('click', open);
    ui.close.addEventListener('click', close);
    ui.overlay.addEventListener('click', (e) => { if (e.target === ui.overlay) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !ui.overlay.hidden) close(); });
    ui.start.addEventListener('click', loadAll);
    ui.stop.addEventListener('click', () => { state.abort = true; });
    ui.sort.addEventListener('change', render);
    ui.period.addEventListener('change', render);
    ui.kindsel.addEventListener('change', render);
    ui.order.addEventListener('click', () => {
      state.desc = !state.desc;
      ui.order.textContent = state.desc ? '↓ High to low' : '↑ Low to high';
      render();
    });
    ui.csv.addEventListener('click', exportCsv);
    ui.videos.addEventListener('click', downloadVideos);
    ui.transcripts.addEventListener('click', exportTranscripts);
    ui.hooks.addEventListener('click', exportHooks);
    ui.style.hidden = !P.style;
    ui.videos.hidden = ui.transcripts.hidden = P.noVideo;
    ui.style.addEventListener('click', openStyle);
  }

  // Opening the panel does nothing on its own; work starts only with "Load & sort".
  function open() {
    const u = P.currentUser();
    if (!u) return;
    if (u !== state.username) {
      state.abort = true;
      state = freshState(u);
      ui.order.textContent = '↓ High to low';
      ui.sheet.hidden = true;
      setLinkedInMode(LI_REACTIONS);
      setStatus('');
    }
    if (liOwnProfile()) {
      setLinkedInMode(LI_IMPRESSIONS);
      if (!state.started) setStatus('Your own profile: posts will be ranked by impressions.');
    }
    ui.user.textContent = `${P.label} · @${u}`;
    ui.overlay.hidden = false;
    render();
    syncButtons();
  }
  function close() { ui.overlay.hidden = true; }

  function setStatus(t) { ui.status.textContent = t; }
  function syncButtons() {
    const working = state.loading || state.busy;
    ui.stop.hidden = !working;
    ui.start.disabled = working;
    ui.start.textContent = state.started ? 'Reload' : 'Load & sort';
    for (const k of ['csv', 'videos', 'transcripts', 'hooks', 'style']) ui[k].disabled = working || !state.items.length;
  }

  function sortedList() {
    const days = +ui.period.value;
    const cutoff = days ? Date.now() / 1000 - days * 86400 : 0;
    const kind = P.kinds ? ui.kindsel.value : '';
    const list = state.items.filter((i) => i.date >= cutoff && (!kind || i.kind === kind));
    const key = ui.sort.value;
    const dir = state.desc ? -1 : 1;
    return list.sort((a, b) => ((a[key] ?? -1) - (b[key] ?? -1)) * dir);
  }
  function median(nums) {
    const a = nums.filter((n) => n != null).sort((x, y) => x - y);
    if (!a.length) return 0;
    const m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }
  function fmtDate(ts) {
    return ts ? new Date(ts * 1000).toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  }

  const KIND_LABEL = { video: 'Video', image: 'Image', text: 'Text' };

  function render() {
    const list = sortedList();
    const med = median(list.map(score));
    const views = list.map((i) => score(i) || 0);
    const avg = list.length ? views.reduce((a, b) => a + b, 0) / list.length : 0;
    const top = views.length ? Math.max(...views) : 0;
    ui.stats.textContent = list.length
      ? `${list.length} ${P.unit} (${state.items.length} loaded) · Median ${fmt.format(med)} · Average ${fmt.format(avg)} · Top ${fmt.format(top)}`
      : '';

    ui.grid.textContent = '';
    if (!list.length) {
      const e = document.createElement('div');
      e.className = 'empty';
      e.textContent = state.loading
        ? 'Loading…'
        : state.started
          ? 'Nothing matches this filter.'
          : `Press "Load & sort" to load and rank all of this account's ${P.unit}. Nothing is requested until then.`;
      ui.grid.appendChild(e);
      return;
    }

    const frag = document.createDocumentFragment();
    list.forEach((i, idx) => {
      const a = document.createElement('a');
      a.className = 'card';
      a.style.paddingTop = P.cardRatio;
      a.href = i.url;
      a.target = '_blank';
      a.rel = 'noopener';

      if (i.thumb) {
        const img = document.createElement('img');
        img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer';
        img.src = i.thumb;
        img.alt = '';
        a.appendChild(img);
      } else {
        const t = document.createElement('div');
        t.className = 'txt';
        t.textContent = i.text || i.caption || '';
        a.appendChild(t);
      }

      const rank = document.createElement('span');
      rank.className = 'rank';
      rank.textContent = '#' + (idx + 1);
      a.appendChild(rank);

      // outlier badge: how many times the median this post did
      if (med && score(i)) {
        const ratio = score(i) / med;
        if (ratio >= 2) {
          const b = document.createElement('span');
          b.className = 'badge';
          b.textContent = ratio.toFixed(1) + 'x';
          a.appendChild(b);
        }
      }
      if (P.kinds && i.kind !== 'video') {
        const k = document.createElement('span');
        k.className = 'kind';
        k.textContent = KIND_LABEL[i.kind] || i.kind;
        a.appendChild(k);
      }

      const info = document.createElement('div');
      info.className = 'info';
      const v = document.createElement('div');
      v.className = 'views';
      v.textContent = P.primaryIcon + (score(i) != null ? fmt.format(score(i)) : '–');
      const s = document.createElement('div');
      const f = (n) => (n != null ? fmt.format(n) : '–');
      s.textContent = P.primary === 'likes'
        ? '💬 ' + f(i.comments) + '   ↻ ' + f(i.shares)
        : '♥ ' + f(i.likes) + '   💬 ' + f(i.comments) +
        (P.id !== 'instagram' ? '   ↻ ' + f(i.shares) : '') +
        (i.engagement != null ? '   ' + (i.engagement * 100).toFixed(1) + '%' : '');
      const meta = document.createElement('div');
      meta.className = 'meta';
      meta.textContent = fmtDate(i.date) + (i.duration != null ? ' · ' + Math.round(i.duration) + 's' : '');
      info.append(v, s, meta);
      a.appendChild(info);

      frag.appendChild(a);
    });
    ui.grid.appendChild(frag);
  }

  // =====================================================================
  // Boot
  // =====================================================================
  let built = false;
  function ensureUI() {
    if (!built) { buildUI(); built = true; }
  }
  function boot() {
    // these sites are SPAs, so watch the URL; the panel is only created (and the button only shown) on profile pages
    let lastPath = '';
    setInterval(() => {
      if (location.pathname === lastPath) return;
      lastPath = location.pathname;
      const onProfile = !!P.currentUser();
      if (onProfile) ensureUI();
      if (built) ui.fab.hidden = !onProfile;
    }, 700);
    // resume a run that needed a full page navigation (Instagram reels tab, LinkedIn activity page)
    let auto = null;
    try { auto = sessionStorage.getItem('socialSorterAutoStart'); sessionStorage.removeItem('socialSorterAutoStart'); } catch {}
    if (auto && auto === P.currentUser()) setTimeout(() => { ensureUI(); open(); loadAll(); }, 1500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  // Test hook for the local test harness only: nothing is exposed unless a test pre-defines __RS_TEST__.
  let saveBlobImpl = null;
  if (window.__RS_TEST__ && typeof window.__RS_TEST__ === 'object') {
    window.__RS_TEST__.api = { platform: P.id, state: () => state, ui, ensureUI, setSaver: (f) => { saveBlobImpl = f; } };
  }
  const _saveBlob = saveBlob;
  // eslint-disable-next-line no-func-assign
  saveBlob = function (blob, name) { return saveBlobImpl ? saveBlobImpl(blob, name) : _saveBlob(blob, name); };
})();
