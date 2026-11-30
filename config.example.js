// Copy this file to config.js and put your own OpenAI API key in it.
// config.js is in .gitignore and never committed. Only background.js reads it; the sites never see it.
self.OPENAI_API_KEY = 'sk-...';

// Transcription. The first model is tried first; the next one is a fallback if it is unavailable.
self.OPENAI_MODELS = ['gpt-transcribe', 'gpt-4o-mini-transcribe'];

// Reads the on-screen text (the visual hook) on covers and first frames.
self.OPENAI_VISION_MODELS = ['gpt-6-luna', 'gpt-6.1-terra'];

// Reverse-engineers an account's writing style into a reusable prompt (X and LinkedIn).
self.OPENAI_TEXT_MODELS = ['gpt-6.2-sol', 'gpt-6.1-terra'];
