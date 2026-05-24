"use client";

import { useEffect, useRef, useState } from "react";

type Event =
  | { stage: "transcribe_start" }
  | { stage: "transcribe_done"; transcript: string; detected: string; ms: number; tokens: number }
  | { stage: "translate_start"; target: string }
  | { stage: "translate_done"; translation: string; reasoning?: string; ms: number; tokens: number }
  | { stage: "tts_start"; voice: string }
  | { stage: "tts_done"; audio_b64: string; format: string; ms: number; bytes: number }
  | { stage: "error"; message: string }
  | { stage: "done"; total_ms: number };

type State = {
  recording: boolean;
  processing: boolean;
  events: Event[];
  inputUrl?: string;
  outputUrl?: string;
  error?: string;
};

const LANGS: { code: string; label: string; flag: string }[] = [
  { code: "en", label: "English", flag: "🇬🇧" },
  { code: "zh", label: "Chinese (中文)", flag: "🇨🇳" },
  { code: "id", label: "Indonesian (Bahasa)", flag: "🇮🇩" },
  { code: "ja", label: "Japanese (日本語)", flag: "🇯🇵" },
  { code: "ko", label: "Korean (한국어)", flag: "🇰🇷" },
  { code: "es", label: "Spanish (Español)", flag: "🇪🇸" },
  { code: "fr", label: "French (Français)", flag: "🇫🇷" },
  { code: "de", label: "German (Deutsch)", flag: "🇩🇪" },
  { code: "ru", label: "Russian (Русский)", flag: "🇷🇺" },
  { code: "pt", label: "Portuguese (Português)", flag: "🇧🇷" },
  { code: "ar", label: "Arabic (العربية)", flag: "🇸🇦" },
  { code: "hi", label: "Hindi (हिन्दी)", flag: "🇮🇳" },
];

const SAMPLES: { id: string; label: string; lang: string; text: string }[] = [
  {
    id: "weather-en",
    label: "🌤 English greeting",
    lang: "en",
    text: "Hello, the weather in Tokyo is wonderful today. I am visiting the Senso-ji temple this afternoon.",
  },
  {
    id: "love-zh",
    label: "❤️ Mandarin",
    lang: "zh",
    text: "你好，今天天气真好，我们一起去公园散步好吗？",
  },
  {
    id: "food-id",
    label: "🍜 Indonesian",
    lang: "id",
    text: "Selamat malam, saya ingin memesan nasi goreng dan teh manis hangat untuk dua orang.",
  },
  {
    id: "biz-ja",
    label: "💼 Japanese",
    lang: "ja",
    text: "おはようございます。本日の会議の資料を確認させていただきました。素晴らしい提案ですね。",
  },
];

export default function Page() {
  const [state, setState] = useState<State>({ recording: false, processing: false, events: [] });
  const [target, setTarget] = useState("zh");
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const elapsedRef = useRef<number>(0);
  const [recElapsed, setRecElapsed] = useState(0);

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  useEffect(() => {
    if (!state.recording) return;
    const t0 = Date.now();
    const id = setInterval(() => setRecElapsed(Math.floor((Date.now() - t0) / 100) / 10), 100);
    return () => clearInterval(id);
  }, [state.recording]);

  async function startRecording() {
    setState({ recording: true, processing: false, events: [] });
    setRecElapsed(0);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mr = new MediaRecorder(stream, { mimeType: pickMime() });
      mediaRecorderRef.current = mr;
      chunksRef.current = [];
      mr.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      mr.onstop = async () => {
        streamRef.current?.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: mr.mimeType });
        const inputUrl = URL.createObjectURL(blob);
        setState((s) => ({ ...s, recording: false, processing: true, inputUrl }));
        await processAudio(blob);
      };
      mr.start();
    } catch (e: any) {
      setState({
        recording: false,
        processing: false,
        events: [],
        error: e?.message ?? "Microphone access denied. Please allow it and try again.",
      });
    }
  }

  function stopRecording() {
    mediaRecorderRef.current?.stop();
  }

  async function loadSample(id: string) {
    const sample = SAMPLES.find((s) => s.id === id);
    if (!sample) return;
    setState({ recording: false, processing: true, events: [] });
    try {
      // Pre-baked TTS sample of the source line, generated server-side on demand.
      const r = await fetch(`/api/sample?id=${id}`);
      if (!r.ok) throw new Error("Failed to load sample audio.");
      const blob = await r.blob();
      const inputUrl = URL.createObjectURL(blob);
      setState((s) => ({ ...s, inputUrl }));
      await processAudio(blob);
    } catch (e: any) {
      setState({
        recording: false,
        processing: false,
        events: [],
        error: e?.message ?? "Sample failed to load.",
      });
    }
  }

  async function processAudio(blob: Blob) {
    try {
      const buf = await blob.arrayBuffer();
      const b64 = arrayBufferToBase64(buf);
      // MiMo expects wav. webm/opus from MediaRecorder needs to be flagged so the
      // server knows the format hint to pass to omni.
      const formatHint = blob.type.includes("webm")
        ? "webm"
        : blob.type.includes("ogg")
        ? "ogg"
        : blob.type.includes("mp4")
        ? "mp4"
        : "wav";
      const r = await fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ audio_b64: b64, format: formatHint, target_lang: target }),
      });
      if (!r.body) throw new Error("No response body.");
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buffer = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += dec.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const tl = line.trim();
          if (!tl) continue;
          let evt: Event;
          try {
            evt = JSON.parse(tl) as Event;
          } catch {
            continue;
          }
          setState((s) => {
            const next = { ...s, events: [...s.events, evt] };
            if (evt.stage === "tts_done") {
              const out = b64ToBlob(evt.audio_b64, "audio/wav");
              next.outputUrl = URL.createObjectURL(out);
            }
            if (evt.stage === "done" || evt.stage === "error") {
              next.processing = false;
            }
            return next;
          });
        }
      }
    } catch (e: any) {
      setState((s) => ({ ...s, processing: false, error: e?.message ?? "Network error" }));
    }
  }

  const transcribe = state.events.find((e) => e.stage === "transcribe_done") as
    | Extract<Event, { stage: "transcribe_done" }>
    | undefined;
  const translate = state.events.find((e) => e.stage === "translate_done") as
    | Extract<Event, { stage: "translate_done" }>
    | undefined;
  const tts = state.events.find((e) => e.stage === "tts_done") as
    | Extract<Event, { stage: "tts_done" }>
    | undefined;
  const errorEvt = state.events.find((e) => e.stage === "error") as
    | Extract<Event, { stage: "error" }>
    | undefined;
  const doneEvt = state.events.find((e) => e.stage === "done") as
    | Extract<Event, { stage: "done" }>
    | undefined;

  const stage1Active = state.processing && !transcribe;
  const stage2Active = !!transcribe && !translate && state.processing;
  const stage3Active = !!translate && !tts && state.processing;

  return (
    <main className="relative mx-auto flex min-h-screen max-w-3xl flex-col px-4 py-8 sm:px-6 sm:py-12">
      <header className="mb-10 text-center">
        <div className="mx-auto mb-4 inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[#ff5f15] via-[#7c3aed] to-[#22c55e] text-2xl font-bold shadow-2xl shadow-[#7c3aed]/20">
          M
        </div>
        <h1 className="mb-2 bg-gradient-to-r from-[#ff5f15] via-[#a855f7] to-[#22c55e] bg-clip-text text-3xl font-bold tracking-tight text-transparent sm:text-4xl">
          MiMo Live Translator
        </h1>
        <p className="text-sm text-[#9b9eae] sm:text-base">
          Speak in any language. Hear it back in another. Three Xiaomi MiMo models, one pipeline.
        </p>
      </header>

      <section className="mb-6 rounded-2xl border border-[#22232e] bg-[#11121a]/60 p-5 backdrop-blur">
        <label className="mb-2 block text-xs font-medium uppercase tracking-wide text-[#7a7d8c]">
          Translate to
        </label>
        <div className="flex flex-wrap gap-2">
          {LANGS.map((l) => (
            <button
              key={l.code}
              onClick={() => setTarget(l.code)}
              disabled={state.processing}
              className={`rounded-full border px-3 py-1.5 text-xs transition ${
                target === l.code
                  ? "border-[#a855f7] bg-[#a855f7]/15 text-white"
                  : "border-[#22232e] bg-[#0a0a0f]/40 text-[#cfd1dc] hover:border-[#a855f7]/60"
              } disabled:opacity-40`}
            >
              <span className="mr-1">{l.flag}</span>
              {l.label}
            </button>
          ))}
        </div>
      </section>

      <section className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="rounded-2xl border border-[#22232e] bg-[#11121a]/60 p-6 text-center backdrop-blur">
          <h3 className="mb-3 text-xs font-medium uppercase tracking-wide text-[#7a7d8c]">
            Record your voice
          </h3>
          <button
            onClick={state.recording ? stopRecording : startRecording}
            disabled={state.processing && !state.recording}
            className={`group relative inline-flex h-20 w-20 items-center justify-center rounded-full transition ${
              state.recording
                ? "bg-red-500 text-white shadow-2xl shadow-red-500/40"
                : "bg-gradient-to-br from-[#ff5f15] to-[#7c3aed] text-white shadow-2xl shadow-[#7c3aed]/30 hover:scale-105"
            } disabled:opacity-40`}
          >
            {state.recording ? (
              <>
                <span className="rec-pulse absolute h-20 w-20 rounded-full bg-red-500/30" />
                <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                  <rect x="6" y="6" width="12" height="12" rx="2" />
                </svg>
              </>
            ) : (
              <svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3zM5 11a1 1 0 1 1 2 0 5 5 0 0 0 10 0 1 1 0 1 1 2 0 7 7 0 0 1-6 6.92V21a1 1 0 1 1-2 0v-3.08A7 7 0 0 1 5 11z" />
              </svg>
            )}
          </button>
          <div className="mt-3 text-xs text-[#9b9eae]">
            {state.recording ? `Recording… ${recElapsed.toFixed(1)}s — tap to stop` : "Tap to record"}
          </div>
        </div>

        <div className="rounded-2xl border border-[#22232e] bg-[#11121a]/60 p-6 backdrop-blur">
          <h3 className="mb-3 text-xs font-medium uppercase tracking-wide text-[#7a7d8c]">
            Or try a sample
          </h3>
          <div className="flex flex-col gap-2">
            {SAMPLES.map((s) => (
              <button
                key={s.id}
                onClick={() => loadSample(s.id)}
                disabled={state.processing || state.recording}
                className="rounded-lg border border-[#22232e] bg-[#0a0a0f]/40 px-3 py-2 text-left text-xs text-[#cfd1dc] transition hover:border-[#a855f7]/60 disabled:opacity-40"
              >
                <div className="font-medium">{s.label}</div>
                <div className="mt-0.5 truncate text-[10.5px] text-[#7a7d8c]">{s.text}</div>
              </button>
            ))}
          </div>
        </div>
      </section>

      {(state.processing || state.events.length > 0 || state.error) && (
        <section className="mb-6 rounded-2xl border border-[#22232e] bg-[#11121a]/60 p-5 backdrop-blur">
          <div className="grid grid-cols-3 gap-2">
            <PipelineStage
              num={1}
              title="Listen"
              model="mimo-v2-omni"
              active={stage1Active}
              done={!!transcribe}
              ms={transcribe?.ms}
            />
            <PipelineStage
              num={2}
              title="Translate"
              model="mimo-v2.5-pro"
              active={stage2Active}
              done={!!translate}
              ms={translate?.ms}
            />
            <PipelineStage
              num={3}
              title="Speak"
              model="mimo-v2.5-tts"
              active={stage3Active}
              done={!!tts}
              ms={tts?.ms}
            />
          </div>

          <div className="mt-5 space-y-3">
            {state.inputUrl && (
              <div className="rounded-xl border border-[#22232e] bg-[#0a0a0f]/40 p-3">
                <div className="mb-1.5 text-[11px] uppercase tracking-wide text-[#7a7d8c]">
                  🎤 Your audio
                </div>
                <audio src={state.inputUrl} controls className="w-full" />
              </div>
            )}

            {transcribe && (
              <div className="rounded-xl border border-[#22232e] bg-[#0a0a0f]/40 p-3">
                <div className="mb-1.5 flex items-center justify-between text-[11px] uppercase tracking-wide text-[#7a7d8c]">
                  <span>📝 Transcript ({transcribe.detected})</span>
                  <span className="lowercase">{transcribe.tokens}t · {transcribe.ms}ms</span>
                </div>
                <div className="text-sm leading-relaxed text-[#e8e9ee]">{transcribe.transcript}</div>
              </div>
            )}

            {translate && (
              <div className="rounded-xl border border-[#a855f7]/30 bg-[#a855f7]/5 p-3">
                <div className="mb-1.5 flex items-center justify-between text-[11px] uppercase tracking-wide text-[#a855f7]">
                  <span>🌐 Translation → {LANGS.find((l) => l.code === target)?.label}</span>
                  <span className="lowercase">{translate.tokens}t · {translate.ms}ms</span>
                </div>
                <div className="text-base leading-relaxed text-white">{translate.translation}</div>
                {translate.reasoning && translate.reasoning.length > 5 && (
                  <details className="mt-2 text-[11px]">
                    <summary className="cursor-pointer text-[#7a7d8c] hover:text-[#cfd1dc]">
                      🧠 view reasoning
                    </summary>
                    <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-[#07060d]/60 p-2 font-mono text-[10.5px] leading-relaxed text-[#9b9eae]">
{translate.reasoning}
                    </pre>
                  </details>
                )}
              </div>
            )}

            {tts && state.outputUrl && (
              <div className="rounded-xl border border-[#22c55e]/30 bg-[#22c55e]/5 p-3">
                <div className="mb-1.5 flex items-center justify-between text-[11px] uppercase tracking-wide text-[#22c55e]">
                  <span>🔊 Output audio</span>
                  <span className="lowercase">{Math.round(tts.bytes / 1024)}KB · {tts.ms}ms</span>
                </div>
                <audio src={state.outputUrl} controls autoPlay className="w-full" />
              </div>
            )}

            {doneEvt && (
              <div className="text-center text-[11px] text-[#7a7d8c]">
                ⚡ Total pipeline: {doneEvt.total_ms}ms
              </div>
            )}

            {(errorEvt || state.error) && (
              <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">
                {errorEvt?.message ?? state.error}
              </div>
            )}
          </div>
        </section>
      )}

      <footer className="mt-auto pt-8 text-center text-xs text-[#7a7d8c]">
        Powered by{" "}
        <a className="text-[#cfd1dc] hover:text-white" href="https://platform.xiaomimimo.com" target="_blank" rel="noreferrer">
          Xiaomi MiMo
        </a>{" "}
        ·{" "}
        <a className="text-[#cfd1dc] hover:text-white" href="https://github.com/akemikai/mimo-live-translator" target="_blank" rel="noreferrer">
          source
        </a>{" "}
        · Submitted to the{" "}
        <a className="text-[#cfd1dc] hover:text-white" href="https://100t.xiaomimimo.com" target="_blank" rel="noreferrer">
          MiMo 100T Token Plan
        </a>
      </footer>
    </main>
  );
}

function PipelineStage({
  num,
  title,
  model,
  active,
  done,
  ms,
}: {
  num: number;
  title: string;
  model: string;
  active: boolean;
  done: boolean;
  ms?: number;
}) {
  return (
    <div
      className={`rounded-xl border p-3 text-center transition ${
        done
          ? "border-[#22c55e]/40 bg-[#22c55e]/5"
          : active
          ? "border-[#a855f7]/40 bg-[#a855f7]/5"
          : "border-[#22232e] bg-[#0a0a0f]/40"
      }`}
    >
      <div className="flex items-center justify-center gap-1.5">
        <span
          className={`flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold ${
            done ? "bg-[#22c55e] text-black" : active ? "bg-[#a855f7] text-white" : "bg-[#22232e] text-[#7a7d8c]"
          }`}
        >
          {done ? "✓" : num}
        </span>
        <span className="text-xs font-medium text-[#e8e9ee]">{title}</span>
      </div>
      <div className="mt-1 font-mono text-[10px] text-[#7a7d8c]">{model}</div>
      {active && (
        <div className="mt-1.5 flex items-center justify-center gap-0.5">
          {[0, 1, 2, 3, 4].map((i) => (
            <span
              key={i}
              className="wave-bar h-3 w-0.5 rounded-full bg-[#a855f7]"
              style={{ animationDelay: `${i * 0.12}s` }}
            />
          ))}
        </div>
      )}
      {done && ms !== undefined && (
        <div className="mt-1 text-[10px] text-[#22c55e]">{ms}ms</div>
      )}
    </div>
  );
}

function pickMime() {
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
  for (const c of candidates) {
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported?.(c)) return c;
  }
  return "";
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const CHUNK = 0x8000;
  let bin = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

function b64ToBlob(b64: string, mime: string): Blob {
  const bin = atob(b64);
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return new Blob([buf], { type: mime });
}
