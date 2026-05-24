import { NextRequest } from "next/server";

export const runtime = "nodejs";
export const maxDuration = 30;

const BASE_URL = process.env.MIMO_BASE_URL || "https://api.xiaomimimo.com/v1";
const API_KEY = process.env.MIMO_API_KEY || "";

const SAMPLES: Record<string, { text: string; voice: string }> = {
  "weather-en": {
    text: "Hello, the weather in Tokyo is wonderful today. I am visiting the Senso-ji temple this afternoon.",
    voice: "Chloe",
  },
  "love-zh": {
    text: "你好，今天天气真好，我们一起去公园散步好吗？",
    voice: "茉莉",
  },
  "food-id": {
    text: "Selamat malam, saya ingin memesan nasi goreng dan teh manis hangat untuk dua orang.",
    voice: "Chloe",
  },
  "biz-ja": {
    text: "おはようございます。本日の会議の資料を確認させていただきました。素晴らしい提案ですね。",
    voice: "Mia",
  },
};

// Cache sample WAVs in memory across invocations (per server instance).
const cache = new Map<string, Buffer>();

export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id") ?? "";
  const sample = SAMPLES[id];
  if (!sample) {
    return new Response("Unknown sample id", { status: 404 });
  }
  if (!API_KEY) {
    return new Response("MIMO_API_KEY not configured", { status: 500 });
  }

  if (cache.has(id)) {
    return new Response(cache.get(id)!, {
      headers: {
        "Content-Type": "audio/wav",
        "Cache-Control": "public, max-age=86400",
      },
    });
  }

  try {
    const r = await fetch(`${BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({
        model: "mimo-v2.5-tts",
        messages: [
          { role: "user", content: "Natural conversational tone, clear pronunciation, moderate pace." },
          { role: "assistant", content: sample.text },
        ],
        audio: { format: "wav", voice: sample.voice },
      }),
    });
    if (!r.ok) {
      const txt = await r.text();
      return new Response(`TTS error: ${txt.slice(0, 300)}`, { status: 502 });
    }
    const data = await r.json();
    const b64 = data?.choices?.[0]?.message?.audio?.data;
    if (!b64) return new Response("Empty TTS audio", { status: 502 });
    const buf = Buffer.from(b64, "base64");
    cache.set(id, buf);
    return new Response(buf, {
      headers: {
        "Content-Type": "audio/wav",
        "Cache-Control": "public, max-age=86400",
      },
    });
  } catch (e: any) {
    return new Response(`Error: ${e?.message ?? "unknown"}`, { status: 500 });
  }
}
