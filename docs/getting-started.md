# Getting started

## Requirements

- Google Chrome (or another Chromium browser that supports Manifest V3 and `world: "MAIN"` content scripts, Chrome 111+).
- Being logged in to the sites you want to use. Social Sorter only sees what your browser can already see.
- An OpenAI API key, only if you want transcripts, on-screen text (hooks) or writing-style prompts.

## Install

```bash
git clone https://github.com/canberkhayretdag/social-sorter.git social-sorter
cd social-sorter
cp config.example.js config.js
```

Open `config.js` and replace `sk-...` with your key. See [Configuration](configuration.md) for the model settings.

Then load the folder into Chrome:

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the folder.
4. Reload any Instagram, X, TikTok or LinkedIn tabs that were open before.

Keep the folder where it is. Chrome loads the extension from that folder every time it starts.

### Updating

```bash
git pull
```

Then press the ↻ button on the Social Sorter card in `chrome://extensions` and reload your open tabs. Your `config.js` is untouched by `git pull` because it isn't tracked.

### Without an OpenAI key

You can skip `config.js`. The extension still loads, sorts, exports the CSV list, downloads videos and uses TikTok's own captions. The OpenAI features (transcripts outside TikTok captions, on-screen text, writing-style prompts) will show an error telling you the key is missing.

## First run

1. Open a profile:
   - Instagram: `instagram.com/<user>` (the extension switches to the Reels tab itself)
   - X: `x.com/<user>` (the Posts or Media tab)
   - TikTok: `tiktok.com/@<user>`
   - LinkedIn: `linkedin.com/in/<user>` (the extension switches to Activity › Posts itself)
2. Click **Sort** in the bottom-right corner. The panel opens. Nothing has been requested yet.
3. Press **Load & sort**. The status line shows the count as posts come in. Press **Stop** whenever you have enough.
4. Choose **Sort by**, **Type** and **Period**. The grid updates instantly.
5. Pick the export scope (**Top 10 / 25 / 50 / 100 / All**) and use the export buttons.

A good order if you want everything in one CSV: **Transcripts** first, then **Hooks (zip)**, then **List (CSV)**. The CSV includes transcripts and on-screen text that were already fetched. Posts that were already processed aren't processed again.

Next: [Features](features.md).
