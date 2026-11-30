# Configuration

All settings are in `config.js`, which you create from `config.example.js`:

```bash
cp config.example.js config.js
```

```js
self.OPENAI_API_KEY = 'sk-...';
self.OPENAI_MODELS = ['gpt-transcribe', 'gpt-4o-mini-transcribe'];
self.OPENAI_VISION_MODELS = ['gpt-6-luna', 'gpt-6.1-terra'];
self.OPENAI_TEXT_MODELS = ['gpt-6.2-sol', 'gpt-6.1-terra'];
```

| Setting | Used for | Default |
|---|---|---|
| `OPENAI_API_KEY` | Every OpenAI call | none |
| `OPENAI_MODELS` | Transcripts | `gpt-transcribe`, falls back to `gpt-4o-mini-transcribe` |
| `OPENAI_VISION_MODELS` | Reading on-screen text on covers and first frames | `gpt-6-luna`, falls back to `gpt-6.1-terra` |
| `OPENAI_TEXT_MODELS` | Writing style → prompt | `gpt-6.2-sol`, falls back to `gpt-6.1-terra` |

Each list is tried in order. The next model is only used when the previous one isn't available (unknown model, no access). Errors like a bad key or no quota stop right away.

After editing `config.js`, press ↻ on the Social Sorter card in `chrome://extensions`.

## Keeping your key safe

- `config.js` is in `.gitignore`. Don't remove that line and don't commit the file.
- Don't share your unpacked folder or a zip of it if it has `config.js` in it.
- Set a monthly spending limit in your OpenAI account, and rotate the key if it was ever shared.

## Costs

Rough guide, depending on the models you pick:

- Transcripts: billed per minute of audio. TikTok posts with captions cost nothing.
- On-screen text: one vision call per post with one or two small images.
- Writing style: one call of about 4,000 to 6,000 tokens per run.

## Built-in limits

These live at the top of `content.js` and `background.js`:

| Limit | Value |
|---|---|
| Pause between list pages | 0.9 to 1.8 s |
| Pause between Instagram detail requests | 0.4 to 0.9 s |
| LinkedIn scroll pace | 2.5 to 4.5 s |
| Parallel transcriptions | 3 |
| Parallel on-screen text reads | 4 |
| Max audio/video sent for transcription | 25 MB |
| Max image size sent | 8 MB |
| Zip part size | 400 MB |
