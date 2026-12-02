// One listening session: a WebSocket at /voice/listen (the page's or an app's, through voice.js) and a provider's
// stream (providers/). The same for every provider:
//   in:  {"type": "start", "language"?, "keyterms"?}, then audio (binary frames: 16 kHz mono PCM16), then {"type": "stop"}
//   out: the provider's events (providers/types.ts), made session-wide: times from the session's start, segment ids
//        unique across streams; plus {"type": "state", "state": "listening"} once it listens and "off" at the end,
//        after which the socket closes. An error the provider can't recover from is sent (with "reason": what it
//        means, in words), then off: voice.js then carries on with the browser's own recognition.
// When a stream drops (an error with retry), a new one opens and gets the last REPLAY_S seconds again, so the words
// said while it dropped aren't lost; finals that end where earlier ones did are the replay's repeats, and dropped.
// turn_end only follows a final (none twice in a row), and the last words get one when the session stops.
// With a gate (judge: gates/index.ts), a pause asks it first whether what was said since the last turn_end is ready:
// send -> turn_end; wait -> nothing yet (the next pause asks again, with more words); drop -> {"type": "drop"} (the
// words are discarded). It can't hold words for long: HOLD_S of quiet after a wait sends them, and so does a pause
// once they're MAX_HOLD_S old; so does a gate that fails or is late, and the session's stop. A gate whose key is
// refused (or out of allowance), or that is late LATE_MAX times in a row, is off for the rest of the session, with
// {"type": "warning", "source": "decision", "message"}: voice carries on, sending at every pause.
// report(part, reason, remember): each problem, for /voice to show; remember: a refused key, not worth trying again.
import type { GateError, Verdict } from "./gates/index.ts";
import { reason, type Options, type Provider, type Stream, type SttEvent } from "./providers/types.ts";

const REPLAY_S = 3, RETRIES = 3, MAX_S = 30 * 60;  // a session hears at most half an hour
const HOLD_S = 5, MAX_HOLD_S = 20, LATE_MAX = 3;
const BYTES_S = 16000 * 2;
const size = (frames: Buffer[]) => frames.reduce((n, b) => n + b.length, 0);

type Judge = (said: string, lastSent: string) => Promise<Verdict>;  // throws a GateError with its reason in words
type Report = (part: "voice" | "decision", reason: string, remember: boolean) => void;

export function session(sock: any, provider: Provider, model: string,
  { judge, report = () => {}, log = console.log }: { judge?: Judge; report?: Report; log?: (line: string) => void } = {}) {
  let stream: Stream | null = null, opening: Promise<void> | null = null, ending = false, done = false;
  let heard = 0;                    // bytes of audio received
  let recent: Buffer[] = [];        // the last REPLAY_S seconds of it (for a new stream)
  let pending: Buffer[] = [];       // frames no open stream has had yet (both lists end with the newest frame)
  let streams = 0, base = 0;        // streams opened; where the current one starts in the session (seconds)
  let lastEnd = 0, turnOpen = false, retries = RETRIES;
  let options: Options = { model };
  let said = "", saidSince = 0, lastSent = "";  // words since the last turn_end or drop; when they began
  let asked = 0, hold: NodeJS.Timeout | undefined;  // asked: numbers the gate's questions (a newer one wins)
  let late = 0;                                      // the gate's late answers in a row
  const verdicts: Record<string, number> = { send: 0, wait: 0, drop: 0, failed: 0 };

  const send = (e: { type: string }) => { if (sock.readyState === 1) sock.send(JSON.stringify(e)); };
  const gated = !!judge;

  function release(how: "turn_end" | "drop") {  // what was said goes to the agent (turn_end) or is dropped
    clearTimeout(hold);
    if (how === "turn_end") lastSent = said;
    said = "";
    asked++;  // an answer still coming is about words that are gone
    send({ type: how });
  }

  async function pause() {
    if (!judge || Date.now() - saidSince > MAX_HOLD_S * 1000) return release("turn_end");
    const n = ++asked, words = said;
    let verdict: Verdict;
    try { verdict = await judge(words, lastSent); late = 0; }
    catch (e: any) { verdict = "send"; verdicts.failed++; gateFailed(e); }
    if (n !== asked || done) return;  // more was said meanwhile, or it ended: their next pause asks again
    verdicts[verdict]++;
    if (verdict !== "wait") return release(verdict === "send" ? "turn_end" : "drop");
    hold = setTimeout(() => release("turn_end"), HOLD_S * 1000);
  }

  function gateFailed(e: GateError & { reason: string }) {
    log(`voice: decision model: ${e.message}; this pause sends`);
    const refused = e.code === "auth" || e.code === "quota", slow = e.code === "late" && ++late >= LATE_MAX;
    if (!refused && !slow) return;  // a one-off
    judge = undefined;
    report("decision", e.reason, refused);
    send({ type: "warning", source: "decision", message: slow
      ? "The decision model is too slow right now, so it's off until you next start the mic. Voice still works and sends at every pause."
      : `The decision model is off: ${e.reason}. Voice still works and sends what you say at every pause.` });
  }

  function event(n: number, e: SttEvent) {
    if (done || n !== streams) return;  // a stream that was replaced or ended
    if (e.type === "partial" || e.type === "state") clearTimeout(hold);  // still talking: their next pause decides
    if (e.type === "partial") return send({ ...e, seg: `${n}:${e.seg}` });
    if (e.type === "final") {
      const start = base + e.start, end = base + e.end;
      if (end <= lastEnd + 0.05) return;  // heard before the stream dropped
      lastEnd = end; turnOpen = true;
      if (!said) saidSince = Date.now();
      said = said ? `${said} ${e.text}` : e.text;
      clearTimeout(hold); asked++;  // more words: the gate's answer on fewer is moot, and the next pause asks
      return send({ ...e, seg: `${n}:${e.seg}`, start, end });
    }
    if (e.type === "turn_end") { if (turnOpen) { turnOpen = false; void pause(); } return; }
    if (e.type === "error" && e.retry && retries-- > 0) {
      log(`voice: ${e.message}; opening a new stream`);
      stream?.abort(); stream = null;
      return void open(true);
    }
    if (e.type === "error") {
      const why = reason(provider.label, e);
      report("voice", why, e.code === "auth" || e.code === "quota");
      send({ ...e, reason: why });
      return void end();
    }
    send(e);
  }

  function open(replay: boolean) {
    const n = ++streams;
    if (replay && size(recent) > size(pending)) pending = [...recent];
    base = (heard - size(pending)) / BYTES_S;
    opening = provider.open(options, (e) => event(n, e)).then((s) => {
      if (done || n !== streams) return s.abort();
      stream = s;
      for (const pcm of pending) s.write(pcm);
      pending = [];
    }, (e: SttEvent) => event(n, e)).finally(() => { if (n === streams) opening = null; });
    return opening;
  }

  async function end(finish = false) {
    if (ending) return;
    ending = true;
    if (finish) {
      await opening;
      await stream?.finish();
      if (said) release("turn_end");
    } else stream?.abort();
    clearTimeout(hold);
    done = true;
    log(`voice: ${(heard / BYTES_S).toFixed(1)} s of audio to ${model}${streams > 1 ? ` (${streams} streams)` : ""}`
      + (gated ? `; gate: ${Object.entries(verdicts).map(([k, v]) => `${v} ${k}`).join(", ")}` : ""));
    send({ type: "state", state: "off" });
    sock.close();
  }

  sock.on("message", (raw: Buffer, binary: boolean) => {
    if (done) return;
    if (binary) {
      if (!streams) return;  // audio before start
      heard += raw.length;
      recent.push(raw);
      let kept = size(recent);
      while (kept - recent[0].length > REPLAY_S * BYTES_S) kept -= recent.shift()!.length;
      if (stream) stream.write(raw); else pending.push(raw);
      if (heard > MAX_S * BYTES_S) void end(true);
      return;
    }
    const m = JSON.parse(String(raw));
    if (m.type === "start" && !streams) {
      options = { model, language: m.language || undefined, keyterms: Array.isArray(m.keyterms) ? m.keyterms.map(String) : undefined };
      void open(false).then(() => { if (stream) send({ type: "state", state: "listening" }); });
    } else if (m.type === "stop") void end(true);
  });
  sock.on("close", () => void end());
}
