// Service worker: holds the OpenAI key and talks to OpenAI.
// The page script downloads the media itself and sends the bytes here (base64),
// so this worker needs no access to Instagram / X / TikTok / LinkedIn servers.
// config.js is gitignored; without it everything except the OpenAI features still works.
try { importScripts('config.js'); } catch { self.OPENAI_API_KEY = ''; }

const MAX_AUDIO_BYTES = 25 * 1024 * 1024; // OpenAI upload limit
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const ALLOWED_PAGES = /^https:\/\/(www\.instagram\.com|x\.com|twitter\.com|www\.tiktok\.com|www\.linkedin\.com)\//;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!ALLOWED_PAGES.test(String(sender?.url || ''))) return;
  let job;
  if (msg?.type === 'transcribe') job = transcribe(msg.audio);
  else if (msg?.type === 'ocr') job = readHook(msg.cover, msg.first);
  else if (msg?.type === 'style') job = styleToPrompt(msg);
  else return;
  job.then(sendResponse, (e) => sendResponse({ ok: false, error: String(e?.message || e) }));
  return true; // async response
});

function needKey() {
  if (!self.OPENAI_API_KEY) throw new Error('No OpenAI key in config.js (copy config.example.js to config.js)');
}

function fromB64(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function checkMedia(m, kind) {
  if (!m || typeof m.b64 !== 'string' || typeof m.mime !== 'string') throw new Error('Invalid media');
  if (!new RegExp(`^(${kind})/`).test(m.mime)) throw new Error('Invalid media type');
}

// only fall back to the next model when this one is unknown / not allowed
function isModelProblem(status, message) {
  return (status === 400 || status === 403 || status === 404) && /model/i.test(message);
}

// ---------- Transcription ----------
async function transcribe(audio) {
  needKey();
  checkMedia(audio, 'audio|video');
  const bytes = fromB64(audio.b64);
  if (bytes.length > MAX_AUDIO_BYTES) throw new Error('File is over the 25 MB limit (video too long)');

  let lastErr = 'Bilinmeyen hata';
  for (const model of self.OPENAI_MODELS || ['gpt-transcribe']) {
    const fd = new FormData();
    fd.append('model', model);
    fd.append('file', new Blob([bytes], { type: audio.mime }), audio.mime.startsWith('audio') ? 'audio.m4a' : 'video.mp4');
    const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${self.OPENAI_API_KEY}` },
      body: fd
    });
    let j = null;
    try { j = await res.json(); } catch {}
    if (res.ok && j) return { ok: true, text: String(j.text || '').trim(), model };
    lastErr = `OpenAI ${res.status}: ${j?.error?.message || res.statusText}`;
    if (!isModelProblem(res.status, lastErr)) break;
  }
  return { ok: false, error: lastErr };
}

// ---------- On-screen text (hook) ----------
const HOOK_SCHEMA = {
  type: 'object',
  properties: {
    cover_text: { type: 'string' },
    first_frame_text: { type: 'string' }
  },
  required: ['cover_text', 'first_frame_text'],
  additionalProperties: false
};

async function readHook(cover, first) {
  needKey();
  for (const m of [cover, first]) {
    if (!m) continue;
    checkMedia(m, 'image');
    if (m.b64.length * 0.75 > MAX_IMAGE_BYTES) throw new Error('Image is too large');
  }
  if (!cover && !first) return { ok: true, cover_text: '', first_frame_text: '' };
  const dataUrl = (m) => `data:${m.mime};base64,${m.b64}`;

  const content = [{
    type: 'input_text',
    text:
      'These are images from a short-form video post (Instagram, X or TikTok). ' +
      (cover ? 'One image is the COVER (thumbnail). ' : 'There is no cover image, return cover_text as "". ') +
      (first ? 'One image is the FIRST FRAME of the video. ' : 'There is no first frame image, return first_frame_text as "". ') +
      'For each, return exactly the text that is written on the image (overlays, titles, subtitles burned into the video), ' +
      'in its original language, casing and reading order, lines joined with a single space. ' +
      'Do not describe the image, do not translate, do not add anything. Empty string if there is no text.'
  }];
  if (cover) content.push({ type: 'input_text', text: 'COVER:' }, { type: 'input_image', image_url: dataUrl(cover), detail: 'low' });
  if (first) content.push({ type: 'input_text', text: 'FIRST FRAME:' }, { type: 'input_image', image_url: dataUrl(first), detail: 'low' });

  let lastErr = 'Bilinmeyen hata';
  for (const model of self.OPENAI_VISION_MODELS || ['gpt-6-luna']) {
    const res = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${self.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        input: [{ role: 'user', content }],
        text: { format: { type: 'json_schema', name: 'hook', schema: HOOK_SCHEMA, strict: true } }
      })
    });
    let j = null;
    try { j = await res.json(); } catch {}
    if (res.ok && j) {
      const text = (j.output || [])
        .filter((o) => o.type === 'message')
        .flatMap((o) => o.content || [])
        .filter((c) => c.type === 'output_text')
        .map((c) => c.text)
        .join('');
      try {
        const out = JSON.parse(text);
        return { ok: true, cover_text: String(out.cover_text || '').trim(), first_frame_text: String(out.first_frame_text || '').trim(), model };
      } catch {
        return { ok: false, error: 'Model did not return JSON' };
      }
    }
    lastErr = `OpenAI ${res.status}: ${j?.error?.message || res.statusText}`;
    if (!isModelProblem(res.status, lastErr)) break;
  }
  return { ok: false, error: lastErr };
}

// ---------- Writing style -> reusable prompt ----------
const STYLE_INSTRUCTIONS = (lang, platform, metric) => `You are an expert ghostwriter and writing-style analyst.

You will receive posts written by one ${platform} account, each with its ${metric} count and how it did against the account's median, plus statistics computed over all of them. Reverse-engineer how this author writes and produce a reusable SYSTEM PROMPT that makes another language model write new ${platform} posts that read as if this author wrote them.

How to analyse:
- Base every claim on the corpus. Be concrete and quantify with the statistics (for example "most posts are 1 to 3 short lines; median 95 characters").
- Cover: voice and attitude; sentence length and rhythm; paragraphing and line breaks; punctuation and capitalisation habits; emoji use; how posts open (hook patterns, written as fill-in templates); how posts end; recurring phrases and verbal tics (quote short ones exactly); vocabulary level; recurring topics, angles and opinions; humour; how the author talks about themselves, their projects and other people; the formats they use (one-liners, lists, questions, announcements, product updates, reactions).
- Compare the top 25% posts by ${metric} with the rest and state concretely what the top ones do differently.

How to write the prompt:
- Write it in second person ("You write..."). Do not tell the model to claim to be this person and do not use their name or handle. It writes in this style, for the user.
- Sections, in this order: Role (one or two lines), Voice, Structure and formatting, Hooks (templates), Endings, Vocabulary and tics, Topics and angles, What the best-performing posts do, Do, Don't, Reference examples, Output.
- Reference examples: 6 to 10 posts copied verbatim from the corpus, a mix of top performers and typical posts, labelled as style references that must not be repeated or lightly rephrased.
- Output section: when the user gives a topic or a rough idea, return only the post text (or the number of variants they ask for), in the author's usual language unless told otherwise, with no explanations.
- Do not sanitise the style. If the author is blunt, sarcastic or provocative, describe that precisely, but do not copy insults aimed at groups of people into the rules.
- Write the prompt itself in ${lang === 'tr' ? 'Turkish' : 'English'}. Keep the reference examples and quoted phrases in their original language.

Return only the prompt, in Markdown, with no preamble.`;

async function styleToPrompt({ platform, metric, username, lang, stats, corpus }) {
  const plat = platform === 'LinkedIn' ? 'LinkedIn' : 'X (Twitter)';
  const met = metric === 'reactions' ? 'reaction' : 'view';
  needKey();
  if (typeof corpus !== 'string' || !corpus.trim()) throw new Error('No posts to analyze');
  if (corpus.length > 200000 || String(stats || '').length > 20000) throw new Error('Data is too large');
  const input = [
    { role: 'developer', content: STYLE_INSTRUCTIONS(lang === 'tr' ? 'tr' : 'en', plat, met) },
    { role: 'user', content: `STATISTICS (JSON):\n${stats}\n\nPOSTS (format: [rank | ${met}s | x median | type | date] text; ⏎ = line break):\n${corpus}` }
  ];
  let lastErr = 'Bilinmeyen hata';
  for (const model of self.OPENAI_TEXT_MODELS || ['gpt-6.2-sol']) {
    const res = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${self.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input, max_output_tokens: 12000 })
    });
    let j = null;
    try { j = await res.json(); } catch {}
    if (res.ok && j) {
      const text = (j.output || [])
        .filter((o) => o.type === 'message')
        .flatMap((o) => o.content || [])
        .filter((c) => c.type === 'output_text')
        .map((c) => c.text)
        .join('')
        .trim();
      if (!text) return { ok: false, error: `Model returned nothing (${j.status || ''} ${j.incomplete_details?.reason || ''})` };
      return { ok: true, text, model, usage: j.usage || null };
    }
    lastErr = `OpenAI ${res.status}: ${j?.error?.message || res.statusText}`;
    if (!isModelProblem(res.status, lastErr)) break;
  }
  return { ok: false, error: lastErr };
}

// exported for local tests (no effect in Chrome)
self.__rsTranscribe = transcribe;
self.__rsReadHook = readHook;
self.__rsStyle = styleToPrompt;
