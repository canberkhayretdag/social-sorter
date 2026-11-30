# How it works

## Files

| File | Runs in | Job |
|---|---|---|
| `manifest.json` | | Manifest V3. Content scripts on the four sites, a background worker, and host access to `api.openai.com` only. |
| `content.js` | The page (`world: "MAIN"`, `document_start`) | Captures the site's own request, loads and ranks posts, builds the panel, downloads media and builds every export. |
| `bridge.js` | The extension's isolated world | Relays messages between `content.js` and `background.js` and validates every payload (type, MIME, size). |
| `background.js` | Service worker | Holds the OpenAI key and is the only part that talks to OpenAI. |
| `config.js` | Service worker | Your key and model choices. Not committed. |
| `icons/` | | The logo and toolbar icons. |

## Loading posts

```
press "Load & sort"
        │
        ▼
Instagram / X / TikTok                     LinkedIn
──────────────────────                     ────────
the page already sent its own              scroll the Activity page like a person
"load this profile's posts" request        (2.5–4.5 s per step)
        │                                          │
content.js remembered it                   LinkedIn renders the next batch itself
(url, headers, body, ids, tokens)                  │
        │                                  read the rendered cards: counts, text,
replay it with our own cursor,             images, post id (from React data)
page after page, 0.9–1.8 s apart                   │
        │                                          │
        └──────────────► normalize ◄───────────────┘
                             │
                  rank, filter, render the grid
```

1. When the page loads, `content.js` wraps `fetch` and `XMLHttpRequest` (except on LinkedIn) and watches for the request the site makes for a profile's post list. It only remembers that request; it doesn't send anything.
2. When you press **Load & sort**, it replays that request with its own cursor until there are no more pages or you press **Stop**. If the request hasn't been seen yet, it nudges the page (for example by opening the Reels tab) so the site makes it.
3. Every platform object (`instagram`, `x`, `tiktok`, `linkedin` in `content.js`) turns the response into the same item shape: id, url, type, views, likes, comments, shares, saves, quotes, engagement, date, duration, caption or text, thumbnail.
4. A `429` from a site stops the run.

## Exports and OpenAI

```
content.js ──(media bytes, base64)──► bridge.js ──(validated)──► background.js ──► api.openai.com
          ◄──────────────── text / JSON ◄──────────────────────────────────────┘
```

- The page script downloads media itself (video, audio, images, captions), because it has the site's cookies.
- For transcripts and on-screen text it sends the bytes to the background worker. The worker accepts messages only from the four sites, checks MIME types and sizes, and calls OpenAI:
  - transcription: `/v1/audio/transcriptions`
  - on-screen text: `/v1/responses` with a JSON schema (`cover_text`, `first_frame_text`)
  - writing style: `/v1/responses` with the stats and the ranked posts
- If the first model in a list isn't available, the next one is tried. Other errors (bad key, quota) are returned as they are.
- Zips are built in memory with a small store-only ZIP writer (video is already compressed), split at 400 MB.

## Privacy

- Nothing runs until you press **Load & sort**. Opening the panel sends no requests.
- Your OpenAI key never reaches the page. Only `background.js` loads `config.js`.
- The background worker can only reach `api.openai.com`. It has no access to the social sites.
- What is sent to OpenAI: audio or video for transcripts, images for on-screen text, and post texts plus stats for writing-style prompts. Nothing else.
- No analytics, no telemetry, no remote code.

## The panel

The panel lives in a closed shadow root, so the page's CSS can't change it and the panel's styles don't leak into the page. It's built element by element with DOM calls and styled with a constructed stylesheet. LinkedIn's Trusted Types policy strips `<style>`, `<select>`, `<option>`, `<label>` and `<textarea>` from `innerHTML`, so `innerHTML` is never used.

## When a site changes

There is no official API, so a site update can break loading. Where to look in `content.js`:

| Platform | Functions |
|---|---|
| Instagram, X, TikTok | `matchRequest` (which request to capture), `fetchPage` (how to replay it), `normalize` (how to read it), `details` (media for exports) |
| LinkedIn | `collect` and `readCard`. Card selectors: `[role="listitem"]` containing `svg[id^="thumbs-up"]`, text in `[data-testid="expandable-text-box"]`, counts from the buttons with the `thumbs-up`, `comment` and `arrows-swap` icons. |
