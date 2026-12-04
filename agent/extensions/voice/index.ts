// Voice input: speech to text, streamed. The browser half: /voice/voice.js (the page's microphone button, browser.js,
// and apps import it) with its mic.js, and the /voice sheet (settings.js); the server half: a session per listening
// (session.ts) and the providers behind it (providers/: all send the same events, so switching is a setting), and
// the gate (gate.ts): the decision model (the decision extension, set up in /decision), if there is one, says at each
// pause whether what was said is ready for the agent.
// Settings (settings.ts: what /voice saved, else the environment), read at each mic start, so no restart:
//   STT_PROVIDER  deepgram | openai-batch | browser (the default; with only STT_BASE_URL set: openai-batch)
//   STT_MODEL     the provider's model (each has a default)
//   and the provider's own: deepgram DEEPGRAM_API_KEY; openai-batch STT_BASE_URL, STT_API_KEY (see each file)
// "browser": no provider here; voice.js uses the browser's own speech recognition (Chrome, Edge, Safari).
// Nothing is checked on save: a key is judged when it's used. A refused one is remembered (settings.ts) and not
// tried again until the settings change; voice falls back meanwhile (the browser's recognition) and says why. A
// decision model that's set up but off (the decision extension's current() says why) is a warning: every pause sends.
// The key stays here: apps are agent-written code, so they stream audio to this server, never to the provider.
//   GET /voice/config     {"mode": "stream" | "browser", "partials": bool, "fallback"?: why it's "browser" though a
//                         provider is set (in words), "warnings": [what else voice.js should say, e.g. no decision model]}
//   WS  /voice/listen     a session (session.ts has its messages)
//   GET /voice/voice.js   the browser side;  GET /voice/mic.js  its AudioWorklet;  GET /voice/settings.js  the sheet
//   GET /voice/settings   for the sheet: {values: {NAME: {value?, from: "saved" | "env" | null}} (no key's value ever),
//                         problems: {voice?: {text, at}}}  (none with CHALKY_LOGIN=off: hosted)
//   page messages         voice {to, text}: the page's speech for an agent, to the team with speak(): what the user
//                         says while the agent works joins one waiting message, so a long talk isn't a turn per pause;
//                         voice_save {changes: {NAME: value | null}} (null: forget the saved one) -> event "voice"
//                         {step: "saved"} | {step: "error", text}
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { judge } from "./gate.ts";
import { configured } from "./providers/index.ts";
import { session } from "./session.ts";
import { NAMES, SECRETS, problems, save, setting, source } from "./settings.ts";

const host = (globalThis as any).chalky;
const json = (res: any, data: object) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data));
const report = (text: string, remember: boolean) => problems().set("voice", { text, at: Date.now(), remember });

// What's in use now: the provider the settings name, unless its key was refused; and the decision model's state
function current() {
  const stt = configured(), refused = problems().get("voice")?.remember;
  const decision = host.api.decision?.current() ?? { name: "off" };
  return {
    provider: refused ? undefined : stt.provider, model: stt.model,
    fallback: refused ? problems().get("voice")!.text : stt.problem,
    decisionModel: decision.model,
    warnings: decision.problem ? [`The decision model is off: ${decision.problem}. Voice still works and sends what you say at every pause.`] : [],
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
    const model = now.decisionModel;
    session(sock, now.provider, now.model!, { judge: model && judge((body, ms) => host.api.decision.ask(model, body, ms)), report });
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
