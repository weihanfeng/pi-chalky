// Deepgram's streaming speech to text (wss://api.deepgram.com/v1/listen; models nova-3, nova-2, ...).
// Settings (../settings.ts): DEEPGRAM_API_KEY, STT_MODEL (default nova-3), DEEPGRAM_BASE_URL (another host, e.g.
// one's own Deepgram; default wss://api.deepgram.com/v1). Or, without DEEPGRAM_API_KEY, through a proxy that speaks
// Deepgram's API (LiteLLM's /deepgram/v1, with a key's budget): STT_BASE_URL (up to /v1) and STT_API_KEY, sent as
// Bearer. Deepgram's own settings win as a set, so a key of Deepgram's never goes to the proxy.
// Its messages, as events: Results with is_final false -> partial, true -> final (segments keyed by their start
// time: a partial and the final that settles it share it); UtteranceEnd (a second without words) -> turn_end;
// SpeechStarted -> state speech. Empty results (silence) are dropped.
import WebSocket from "ws";
import { setting } from "../settings.ts";
import { fail, type Provider, type SttEvent } from "./types.ts";

const KEEP_ALIVE_MS = 5000;  // Deepgram closes a stream after 10 s without audio; the page may pause sending

// where the stream goes, and with what: Deepgram itself (Token) or a proxy (Bearer)
function target() {
  const own = setting("DEEPGRAM_API_KEY");
  if (own) return { base: setting("DEEPGRAM_BASE_URL") || "wss://api.deepgram.com/v1", auth: `Token ${own}` };
  const base = setting("STT_BASE_URL"), key = setting("STT_API_KEY");
  return base ? { base, auth: key ? `Bearer ${key}` : undefined } : null;
}

const provider: Provider = {
  label: "Deepgram",
  model: "nova-3",
  partials: true,
  problem: () => target() ? null : "Deepgram needs an API key",

  open({ model, language, keyterms = [] }, emit) {
    const query = new URLSearchParams({ model, encoding: "linear16", sample_rate: "16000", channels: "1",
      interim_results: "true", smart_format: "true", vad_events: "true", endpointing: "300", utterance_end_ms: "1000" });
    if (language) query.set("language", language);
    for (const term of keyterms) query.append(model.startsWith("nova-3") ? "keyterm" : "keywords", term);
    const { base, auth } = target()!;
    const ws = new WebSocket(`${base.replace(/\/$/, "")}/listen?${query}`, { headers: auth ? { authorization: auth } : {} });
    let opened = false, finishing = false, wrote = Date.now(), timer: NodeJS.Timeout | undefined;

    ws.on("message", (raw) => {
      const m = JSON.parse(String(raw));
      if (m.type === "Results") {
        const text = (m.channel?.alternatives?.[0]?.transcript ?? "").trim();
        if (!text) return;
        const seg = m.start.toFixed(2);
        emit(m.is_final ? { type: "final", seg, text, start: m.start, end: m.start + m.duration } : { type: "partial", seg, text });
      } else if (m.type === "UtteranceEnd") emit({ type: "turn_end" });
      else if (m.type === "SpeechStarted") emit({ type: "state", state: "speech" });
    });

    return new Promise((resolve, reject) => {
      ws.on("unexpected-response", (_req, res) => {  // refused before it opened: the status says why
        const s = res.statusCode ?? 0, why = `deepgram: ${s} ${res.headers["dg-error"] ?? res.statusMessage ?? ""}`.trim();
        reject(s === 401 || s === 403 ? fail("auth", why) : s === 402 || s === 429 ? fail("quota", why, s === 429)
          : fail("provider", why, s >= 500));
      });
      ws.on("error", (e) => reject(fail("network", `deepgram: ${e.message}`, true)));
      ws.on("open", () => {
        opened = true;
        timer = setInterval(() => { if (Date.now() - wrote > KEEP_ALIVE_MS) ws.send('{"type":"KeepAlive"}'); }, KEEP_ALIVE_MS);
        resolve({
          write(pcm) { if (ws.readyState === WebSocket.OPEN && !finishing) { ws.send(pcm); wrote = Date.now(); } },
          finish() {
            finishing = true;
            if (ws.readyState !== WebSocket.OPEN) return Promise.resolve();
            ws.send('{"type":"CloseStream"}');  // it sends the last results, then closes
            return new Promise((done) => {
              const late = setTimeout(() => ws.terminate(), 5000);  // terminate() closes it too
              ws.once("close", () => { clearTimeout(late); done(); });
            });
          },
          abort() { finishing = true; ws.terminate(); },
        });
      });
      ws.on("close", (code, reason) => {
        clearInterval(timer);
        if (finishing || !opened) return;  // before it opened: the promise was rejected
        // 1008: it couldn't read the audio; 1011 and the rest: its side or the network, worth a new stream
        const event: SttEvent = code === 1008 ? fail("audio", `deepgram: ${reason || "bad audio"}`)
          : fail("network", `deepgram closed the stream (${code}${reason.length ? ` ${reason}` : ""})`, true);
        emit(event);
      });
    });
  },
};

export default provider;
