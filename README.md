# MiMo Live Translator

Speak in any language, hear it back in another. A live demo of three Xiaomi MiMo models cooperating in a single pipeline:

| Stage | Model | Role |
|-------|-------|------|
| 1. Listen | `mimo-v2-omni` | Transcribes audio + auto-detects source language |
| 2. Translate | `mimo-v2.5-pro` | Translates the transcript into the target language (with `reasoning_content` shown) |
| 3. Speak | `mimo-v2.5-tts` | Renders the translation as natural speech |

The whole pipeline runs server-side, with NDJSON event streaming back to the UI so you see each stage light up live.

## Why this matters for MiMo

Most "AI translator" demos chain together OpenAI Whisper + GPT + ElevenLabs. **This one runs end-to-end on a single vendor — and on models you can't get anywhere else.** `mimo-v2-omni` (multimodal audio I/O) and the `mimo-v2.5-tts` voice family are exclusive to the official MiMo platform. OpenRouter doesn't host them.

`reasoning_content` from the translation step is also exposed in the UI — a glimpse into how MiMo decides phrasing.

## Run locally

```bash
pnpm install
echo "MIMO_API_KEY=sk-..." > .env.local
pnpm dev
```

## Architecture

- `app/page.tsx` — Mic recorder (`MediaRecorder`), language picker, pipeline timeline, audio I/O players.
- `app/api/translate/route.ts` — 3-stage server pipeline streaming NDJSON events.
- `app/api/sample/route.ts` — Pre-baked TTS samples so the demo works without a mic.

Submitted to the [MiMo 100T Token Plan](https://100t.xiaomimimo.com).
