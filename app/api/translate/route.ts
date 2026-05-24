import { NextRequest } from "next/server";

export const runtime = "nodejs";
export const maxDuration = 60;

const BASE_URL = process.env.MIMO_BASE_URL || "https://api.xiaomimimo.com/v1";
const API_KEY = process.env.MIMO_API_KEY || "";

const VOICE_BY_LANG: Record<string, string> = {
  en: "Chloe",
  zh: "茉莉",
  id: "Chloe", // MiMo TTS doesn't have an Indonesian voice — Chloe handles it readably
  ja: "Mia",
  ko: "Mia",
  es: "Chloe",
  fr: "Chloe",
  de: "Dean",
  ru: "Milo",
  pt: "Chloe",
  ar: "Milo",
  hi: "Mia",
};

const LANG_NAMES: Record<string, string> = {
  en: "English",
  zh: "Chinese (Mandarin)",
  id: "Indonesian (Bahasa Indonesia)",
  ja: "Japanese",
  ko: "Korean",
  es: "Spanish",
  fr: "French",
  de: "German",
  ru: "Russian",
  pt: "Portuguese (Brazilian)",
  ar: "Arabic",
  hi: "Hindi",
};

type Stage =
  | "transcribe_start"
  | "transcribe_done"
  | "translate_start"
  | "translate_done"
  | "tts_start"
  | "tts_done"
  | "error"
  | "done";

type Event =
  | { stage: "transcribe_start" }
  | { stage: "transcribe_done"; transcript: string; detected: string; ms: number; tokens: number }
  | { stage: "translate_start"; target: string }
  | { stage: "translate_done"; translation: string; reasoning?: string; ms: number; tokens: number }
  | { stage: "tts_start"; voice: string }
  | { stage: "tts_done"; audio_b64: string; format: string; ms: number; bytes: number }
  | { stage: "error"; message: string }
  | { stage: "done"; total_ms: number };

async function callMimo(body: any) {
  const r = await fetch(`${BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${API_KEY}`,
    },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const txt = await r.text();
    throw new Error(`MiMo API ${r.status}: ${txt.slice(0, 400)}`);
  }
  return r.json();
}

export async function POST(req: NextRequest) {
  if (!API_KEY) {
    return new Response(
      JSON.stringify({ error: "MIMO_API_KEY not configured." }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }

  let body: { audio_b64?: string; format?: string; target_lang?: string };
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON body." }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const audioB64 = String(body.audio_b64 ?? "");
  const format = String(body.format ?? "wav");
  const targetLang = String(body.target_lang ?? "en");

  if (!audioB64) {
    return new Response(JSON.stringify({ error: "audio_b64 required." }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }
  // Cap input audio at ~5MB base64 to avoid runaway costs.
  if (audioB64.length > 7_000_000) {
    return new Response(JSON.stringify({ error: "Audio too large (max ~5MB)." }), {
      status: 413,
      headers: { "Content-Type": "application/json" },
    });
  }

  const targetName = LANG_NAMES[targetLang] ?? "English";
  const voice = VOICE_BY_LANG[targetLang] ?? "Chloe";

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const enc = new TextEncoder();
      const send = (e: Event) => controller.enqueue(enc.encode(JSON.stringify(e) + "\n"));
      const t0 = Date.now();

      try {
        // ---------- Stage 1: omni transcription + language detect ----------
        send({ stage: "transcribe_start" });
        const t1 = Date.now();
        const transcribe = await callMimo({
          model: "mimo-v2-omni",
          messages: [
            {
              role: "system",
              content:
                "You are MiMo, a transcription assistant. Listen to the audio and reply with a single line of valid JSON: {\"transcript\":\"<verbatim>\",\"language\":\"<ISO 639-1 code>\"}. No prose, no markdown, no extra text.",
            },
            {
              role: "user",
              content: [{ type: "input_audio", input_audio: { data: audioB64, format } }],
            },
          ],
          max_completion_tokens: 600,
          temperature: 0.1,
        });

        const rawT = transcribe?.choices?.[0]?.message?.content ?? "";
        let transcript = "";
        let detected = "unknown";
        try {
          const m = rawT.match(/\{[\s\S]*\}/);
          const parsed = JSON.parse(m ? m[0] : rawT);
          transcript = String(parsed.transcript ?? "").trim();
          detected = String(parsed.language ?? "unknown").trim().toLowerCase();
        } catch {
          // Fallback: treat whole content as transcript.
          transcript = rawT.trim();
        }
        if (!transcript) {
          send({ stage: "error", message: "Could not transcribe — no speech detected." });
          send({ stage: "done", total_ms: Date.now() - t0 });
          controller.close();
          return;
        }
        send({
          stage: "transcribe_done",
          transcript,
          detected,
          ms: Date.now() - t1,
          tokens: transcribe?.usage?.total_tokens ?? 0,
        });

        // Skip translation when source == target.
        let translation = transcript;
        let reasoning: string | undefined;
        let translateTokens = 0;
        let translateMs = 0;

        if (detected !== targetLang) {
          // ---------- Stage 2: translation via v2.5-pro ----------
          send({ stage: "translate_start", target: targetName });
          const t2 = Date.now();
          const translate = await callMimo({
            model: "mimo-v2.5-pro",
            messages: [
              {
                role: "system",
                content: `You are MiMo, a professional simultaneous interpreter. Translate the user's text into natural, fluent ${targetName}. Preserve tone and meaning. Reply with ONLY the translation — no quotes, no labels, no preamble, no explanation.`,
              },
              { role: "user", content: transcript },
            ],
            max_completion_tokens: 1500,
            temperature: 0.4,
          });
          translation = String(translate?.choices?.[0]?.message?.content ?? "").trim();
          reasoning = translate?.choices?.[0]?.message?.reasoning_content ?? undefined;
          translateTokens = translate?.usage?.total_tokens ?? 0;
          translateMs = Date.now() - t2;
          if (!translation) translation = transcript; // fallback
          send({
            stage: "translate_done",
            translation,
            reasoning: reasoning ? String(reasoning).slice(0, 1500) : undefined,
            ms: translateMs,
            tokens: translateTokens,
          });
        } else {
          send({
            stage: "translate_done",
            translation,
            reasoning: "(source already in target language — translation skipped)",
            ms: 0,
            tokens: 0,
          });
        }

        // ---------- Stage 3: TTS via v2.5-tts ----------
        send({ stage: "tts_start", voice });
        const t3 = Date.now();
        const tts = await callMimo({
          model: "mimo-v2.5-tts",
          messages: [
            {
              role: "user",
              content: "Natural conversational tone, clear pronunciation, moderate pace.",
            },
            { role: "assistant", content: translation.slice(0, 800) },
          ],
          audio: { format: "wav", voice },
        });
        const audioOut = tts?.choices?.[0]?.message?.audio?.data;
        if (!audioOut) {
          send({ stage: "error", message: "TTS returned no audio." });
        } else {
          // Estimate decoded bytes from base64 length.
          const bytes = Math.floor((audioOut.length * 3) / 4);
          send({
            stage: "tts_done",
            audio_b64: audioOut,
            format: "wav",
            ms: Date.now() - t3,
            bytes,
          });
        }

        send({ stage: "done", total_ms: Date.now() - t0 });
      } catch (e: any) {
        send({ stage: "error", message: e?.message ?? "unknown error" });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
