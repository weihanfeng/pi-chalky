// Any OpenAI-style transcription endpoint: POST {STT_BASE_URL}/audio/transcriptions, one complete audio file per
// request (OpenAI, Groq, Mistral, vLLM; others through LiteLLM). Settings (../settings.ts): STT_BASE_URL,
// STT_API_KEY, STT_MODEL (default whisper-1).
// It takes whole files, so the stream is cut into pieces here, at pauses: a piece ends after QUIET_MS of quiet once it
// is MIN_MS long, or at MAX_MS anyway; pieces without speech aren't sent. Each piece is one final (no partials), sent
// one at a time, in order, with the text before it as the prompt; a piece cut at a pause is followed by turn_end.
import { setting } from "../settings.ts";
import { fail, type Provider, type SttEvent } from "./types.ts";

const QUIET_MS = 700, MIN_MS = 2000, MAX_MS = 10000;
const RATE = 16000;  // samples a second; 2 bytes each

// A WAV file: the 44-byte header, then the samples
function wav(pcm: Buffer) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

const rms = (pcm: Buffer) => {
  let sum = 0;
  for (let i = 0; i + 1 < pcm.length; i += 2) sum += (pcm.readInt16LE(i) / 32768) ** 2;
  return Math.sqrt(sum / Math.max(1, pcm.length / 2));
};

const provider: Provider = {
  label: "the speech-to-text endpoint",
  model: "whisper-1",
  partials: false,
  problem: () => setting("STT_BASE_URL") ? null : "The OpenAI-style endpoint needs a base URL",

  async open({ model, language }, emit) {
    const base = setting("STT_BASE_URL")!.replace(/\/$/, ""), key = setting("STT_API_KEY");
    let piece: Buffer[] = [], pieceStart = 0, at = 0;  // at: seconds of audio so far
    let floor = 0.005, spoke = false, quietSince: number | null = null;  // floor: the room's quiet level, learned
    let lastText = "", queue = Promise.resolve(), failed = false;

    async function send(audio: Buffer, start: number, end: number, turn: boolean) {
      if (failed) return;
      const form = new FormData();
      form.append("file", new Blob([wav(audio)], { type: "audio/wav" }), "piece.wav");
      form.append("model", model);
      if (language) form.append("language", language);
      if (lastText) form.append("prompt", lastText.slice(-200));
      let event: SttEvent | null = null;
      try {
        const r = await fetch(`${base}/audio/transcriptions`, { method: "POST", body: form,
          headers: key ? { authorization: `Bearer ${key}` } : {} });
        const data: any = await r.json().catch(() => ({}));
        const why = `speech to text: ${r.status} ${data.error?.message ?? ""}`.trim();
        if (r.status === 401 || r.status === 403) event = fail("auth", why);
        else if (r.status === 402 || r.status === 429) event = fail("quota", why);
        else if (!r.ok) event = fail(r.status === 400 ? "audio" : "provider", why);
        else if ((data.text ?? "").trim()) {
          lastText = data.text.trim();
          emit({ type: "final", seg: start.toFixed(2), text: lastText, start, end });
          if (turn) emit({ type: "turn_end" });
        }
      } catch (e: any) { event = fail("network", `speech to text: ${e.message}`); }
      if (event) { failed = true; emit(event); }  // one failed piece ends it: the next would likely fail too
    }

    function cut(turn: boolean) {
      if (spoke) { const audio = Buffer.concat(piece), start = pieceStart, end = at; queue = queue.then(() => send(audio, start, end, turn)); }
      piece = []; pieceStart = at; spoke = false; quietSince = null;
    }

    return {
      write(pcm) {
        piece.push(pcm);
        at += pcm.length / 2 / RATE;
        const level = rms(pcm), speaking = level > Math.max(0.008, floor * 3);
        floor += (level - floor) * (speaking ? 0.001 : 0.05);  // follows the room, slowly while someone speaks
        if (speaking) { if (!spoke) emit({ type: "state", state: "speech" }); spoke = true; quietSince = null; }
        else quietSince ??= at;
        const age = (at - pieceStart) * 1000;
        if (spoke && quietSince !== null && (at - quietSince) * 1000 > QUIET_MS && age > MIN_MS) cut(true);
        else if (age > MAX_MS) cut(false);  // a long speech is cut anyway; silence just starts over
      },
      async finish() { cut(true); await queue; },
      abort() { failed = true; piece = []; },
    };
  },
};

export default provider;
