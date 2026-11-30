<p align="center">
  <img src="docs/assets/banner.png" alt="Social Sorter" width="100%">
</p>

<p align="center">
  <b>A Chrome extension that loads every post on an Instagram, X, TikTok or LinkedIn profile, ranks them, and exports what worked.</b>
</p>

<p align="center">
  <a href="docs/getting-started.md">Getting started</a> ·
  <a href="docs/features.md">Features</a> ·
  <a href="docs/platforms.md">Platforms</a> ·
  <a href="docs/how-it-works.md">How it works</a> ·
  <a href="docs/configuration.md">Configuration</a> ·
  <a href="docs/troubleshooting.md">Troubleshooting</a>
</p>

---

Open a profile, press **Load & sort**, and Social Sorter pulls the account's full post history, not just what is on screen. Then it ranks every post by views, likes, comments, shares, saves, engagement rate or date, and lets you export the list, the videos, the transcripts and the hooks.

It does nothing until you press the button. No background scraping, no requests on page load.

## Features

- **Rank a whole profile.** Sort by views, likes, comments, shares, saves, quotes, engagement rate or date. Filter by post type and time period. Posts that did 2x or more of the median get an outlier badge.
- **Export the list.** CSV with link, username, counts, engagement rate, date, duration, caption, transcript and on-screen text.
- **Download videos.** The top 10, 25, 50, 100 or all of them, in your sorted order, as zip files.
- **Transcripts.** Every video post as a ranked Markdown file. TikTok's own captions are used when they exist (free); everything else goes through OpenAI.
- **Hooks.** The cover image, the first frame and the text written on them, side by side for every post, in an HTML page you can scroll through.
- **Writing style → prompt** (X and LinkedIn). Reverse-engineers how an account writes into a system prompt you can give to any model.
- **Your own LinkedIn.** On your own profile it ranks by impressions and shows engagement rate per impression.

| | Instagram | X | TikTok | LinkedIn |
|---|:-:|:-:|:-:|:-:|
| Load full history | ✓ | ✓ | ✓ | ✓ |
| Primary metric | Views | Views | Views | Impressions (own) / Reactions |
| CSV list | ✓ | ✓ | ✓ | ✓ |
| Videos (zip) | ✓ | ✓ | ✓ | |
| Transcripts | ✓ | ✓ | ✓ (free captions first) | |
| Hooks (zip) | ✓ | ✓ | ✓ | ✓ |
| Writing style → prompt | | ✓ | | ✓ |

## Install

Social Sorter isn't on the Chrome Web Store. You load it unpacked:

```bash
git clone https://github.com/canberkhayretdag/social-sorter.git social-sorter
cd social-sorter
cp config.example.js config.js   # then put your OpenAI key in config.js
```

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and pick the `social-sorter` folder.
3. Reload any Instagram, X, TikTok or LinkedIn tabs that were already open.

The OpenAI key is only needed for transcripts, on-screen text and writing-style prompts. Sorting, the CSV list, video downloads and TikTok captions work without it. See [Getting started](docs/getting-started.md) for details.

## Quick start

1. Go to a profile, for example `instagram.com/<user>`, `x.com/<user>`, `tiktok.com/@<user>` or `linkedin.com/in/<user>`.
2. Click the **Sort** button in the bottom-right corner.
3. Press **Load & sort**. Stop at any time with **Stop**.
4. Pick a sort order and filters, then use the export buttons. Exports follow the order and filters on screen.

## Privacy and safety

- Nothing is requested until you press **Load & sort**.
- Instagram, X and TikTok are loaded by replaying the site's own request with a polite delay between pages. LinkedIn is never called directly: the extension scrolls the page and reads the cards LinkedIn renders.
- Your OpenAI key lives only in the extension's background worker. The sites never see it, and the worker only talks to `api.openai.com`.
- `config.js` is in `.gitignore`. Never commit it.

More in [How it works](docs/how-it-works.md).

## Development

There is no build step. Edit the files, press ↻ on the extension card in `chrome://extensions`, and reload the tab.

```bash
cd tests && npm install && npm test   # jsdom tests: panel builds on all four sites, LinkedIn card parsing and modes
```

Project layout and internals are in [How it works](docs/how-it-works.md).

## Disclaimer

Social Sorter is a personal tool. It isn't affiliated with or endorsed by Instagram, Meta, X, TikTok or LinkedIn, and it uses no official API. It only sees what your logged-in browser can already see. Sites change without notice, so things can break. Use it on your own accounts or for research, respect each platform's terms, and don't hammer profiles. LinkedIn in particular is known to restrict accounts that use automation tools.

## License

[MIT](LICENSE) © 2026 Canberk Hayretdag
