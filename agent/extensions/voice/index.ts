// Voice input: speech to text, streamed. The browser half: /voice/voice.js (the page's microphone button, browser.js,
// and apps import it) with its mic.js, and the /voice sheet (settings.js); the server half: a session per listening
// (session.ts) and the providers behind it (providers/: all send the same events, so switching is a setting).
// Settings (settings.ts: what /voice saved, else the environment), read at each mic start, so no restart:
//   STT_PROVIDER  deepgram | openai-batch | browser (the default; with only STT_BASE_URL set: openai-batch)
//   STT_MODEL     the provider's model (each has a default)
//   and the provider's own: deepgram DEEPGRAM_API_KEY; openai-batch STT_BASE_URL, STT_API_KEY (see each file)
//   VOICE_GATE    clef-flash | clef | jev | systemone | off (the default): a decision model that says, at each
//                 pause, whether what was said is ready for the agent (gates/), with its own key
// "browser": no provider here; voice.js uses the browser's own speech recognition (Chrome, Edge, Safari).
// Nothing is checked on save: a key is judged when it's used. A refused one is remembered (settings.ts) and not
// tried again until the settings change; voice falls back meanwhile (the browser's recognition; no decision model)
// and says why.
// The key stays here: apps are agent-written code, so they stream audio to this server, never to the provider.
//   GET /voice/config     {"mode": "stream" | "browser", "partials": bool, "fallback"?: why it's "browser" though a
//                         provider is set (in words), "warnings": [what else voice.js should say, e.g. no decision model]}
//   WS  /voice/listen     a session (session.ts has its messages)
//   GET /voice/voice.js   the browser side;  GET /voice/mic.js  its AudioWorklet;  GET /voice/settings.js  the sheet
//   GET /voice/settings   for the sheet: {values: {NAME: {value?, from: "saved" | "env" | null}} (no key's value ever),
//                         problems: {voice?, decision?: {text, at}}}  (none with CHALKY_LOGIN=off: hosted)
//   page messages         voice {to, text}: the page's speech for an agent, to the team with speak(): while the agent
//                         works for the user it goes into that turn; while it works for another agent it joins one
//                         waiting message, so a long talk isn't a turn per pause;
//                         voice_save {changes: {NAME: value | null}} (null: forget the saved one) -> event "voice"
//                         {step: "saved"} | {step: "error", text}
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { configuredGate, decide, reason, type GateError } from "./gates/index.ts";
import { configured } from "./providers/index.ts";
import { session } from "./session.ts";
import { NAMES, SECRETS, problems, save, setting, source } from "./settings.ts";

const host = (globalThis as any).chalky;
const json = (res: any, data: object) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data));
const report = (part: string, text: string, remember: boolean) => problems().set(part, { text, at: Date.now(), remember });

// What's in use now: the provider and gate the settings name, less any whose key was refused
function current() {
  const stt = configured(), gate = configuredGate(), known = problems();
  const sttRefused = known.get("voice")?.remember, gateRefused = known.get("decision")?.remember;
  const fallback = sttRefused ? known.get("voice")!.text : stt.problem;
  const gateOff = gateRefused ? known.get("decision")!.text : gate.problem;
  return {
    provider: sttRefused ? undefined : stt.provider, model: stt.model,
    gate: gateRefused ? undefined : gate.gate, fallback,
    warnings: gateOff ? [`The decision model is off: ${gateOff}. Voice still works and sends what you say at every pause.`] : [],
  };
}

export default function (_pi: ExtensionAPI) {
  const hosted = process.env.CHALKY_LOGIN === "off";  // the platform supplies voice: no /voice

  for (const name of ["voice.js", "mic.js", "settings.js"])
    host.routes.set(`/voice/${name}`, (_req: any, res: any) => host.file(res, `${import.meta.dirname}/${name}`));
  host.routes.set("/voice/config", (_req: any, res: any) => {
    const now = current();
    json(res, now.provider ? { mode: "stream", partials: now.provider.partials, warnings: now.warnings }
      : { mode: "browser", partials: true, fallback: now.fallback, warnings: now.warnings });
  });
  host.wsRoutes.set("/voice/listen", (sock: any) => {
    const now = current();
    if (!now.provider) return sock.close(1008, "no speech-to-text provider: use the browser's");
    const gate = now.gate;
    const judge = gate && ((said: string, lastSent: string) => decide(gate, said, lastSent)
      .catch((e: GateError) => { throw Object.assign(e, { reason: reason(gate, e) }); }));
    session(sock, now.provider, now.model!, { judge, report });
  });

  if (!hosted) host.routes.set("/voice/settings", (_req: any, res: any) => json(res, {
    values: Object.fromEntries(NAMES.map((n) => [n, { from: source(n), ...(SECRETS.has(n) ? {} : { value: setting(n) }) }])),
    problems: Object.fromEntries(problems()),
  }));

  host.pageHandlers.set("voice", (msg: any) => {
    if (msg.type === "voice" && String(msg.text ?? "").trim()) {
      const to = msg.to === "main" || !host.agents.has(msg.to) ? "agent1" : msg.to;  // as the page's chat
      if (host.api.team) host.api.team.speak(to, msg.text.trim()); else host.send("user", to, msg.text.trim());
    }
    if (msg.type === "voice_save" && !hosted) {
      try { save(msg.changes ?? {}); host.broadcast("voice", { step: "saved" }); }
      catch (e: any) { host.broadcast("voice", { step: "error", text: e.message }); }
    }
  });
}
