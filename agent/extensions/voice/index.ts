// Voice input: speech to text, streamed. The browser half: /voice/voice.js (the page's microphone button, browser.js,
// and apps import it) with its mic.js; the server half: a session per listening (session.ts) and the providers
// behind it (providers/: all send the same events, so switching is a setting).
// Settings (environment, like MODEL_*):
//   STT_PROVIDER  deepgram | openai-batch | browser (the default; with only STT_BASE_URL set: openai-batch)
//   STT_MODEL     the provider's model (each has a default)
//   and the provider's own: deepgram DEEPGRAM_API_KEY; openai-batch STT_BASE_URL, STT_API_KEY (see each file)
//   VOICE_GATE    clef-flash | clef | jev | off (the default): a decision model that says, at each pause, whether
//                 what was said is ready for the agent (gates/), with its own key
// "browser": no provider here; voice.js uses the browser's own speech recognition (Chrome, Edge, Safari).
// The key stays here: apps are agent-written code, so they stream audio to this server, never to the provider.
//   GET /voice/config     {"mode": "stream" | "browser", "partials": bool, "problem"?: what the settings lack}
//   WS  /voice/listen     a session (session.ts has its messages)
//   GET /voice/voice.js   the browser side;  GET /voice/mic.js  its AudioWorklet
// The page's speech for an agent arrives as {"type": "voice", "to", "text"} and goes to the team with speak(): what
// the user says while the agent works joins one waiting message, so a long talk isn't a turn per pause.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { configuredGate, decide } from "./gates/index.ts";
import { configured } from "./providers/index.ts";
import { session } from "./session.ts";

const host = (globalThis as any).chalky;

export default function (_pi: ExtensionAPI) {
  const stt = configured();
  const gate = configuredGate();
  if (!host.wsRoutes.has("/voice/listen")) {  // said once, not by every agent's load
    if (stt.problem) console.error(`voice: ${stt.problem}; the page uses the browser's speech recognition`);
    if (gate.problem) console.error(`voice: ${gate.problem}; every pause sends`);
  }
  const judge = gate.gate && ((said: string, lastSent: string) => decide(gate.gate!, said, lastSent));
  const config = stt.provider ? { mode: "stream", partials: stt.provider.partials } : { mode: "browser", partials: true, problem: stt.problem };

  for (const name of ["voice.js", "mic.js"]) host.routes.set(`/voice/${name}`, (_req: any, res: any) => host.file(res, `${import.meta.dirname}/${name}`));
  host.routes.set("/voice/config", (_req: any, res: any) =>
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(config)));
  host.wsRoutes.set("/voice/listen", (sock: any) => {
    if (!stt.provider) return sock.close(1008, "no speech-to-text provider: use the browser's");
    session(sock, stt.provider, stt.model!, { judge });
  });
  host.pageHandlers.set("voice", (msg: any) => {
    if (msg.type !== "voice" || !String(msg.text ?? "").trim()) return;
    const to = msg.to === "main" || !host.agents.has(msg.to) ? "agent1" : msg.to;  // as the page's chat
    if (host.api.team) host.api.team.speak(to, msg.text.trim()); else host.send("user", to, msg.text.trim());
  });
}
