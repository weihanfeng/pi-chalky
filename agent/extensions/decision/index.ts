// Decision models (models/): small, fast models that answer questions about a state as probabilities, for the parts of
// Chalky that need a quick judgement without an agent's turn (voice asks one, at each pause, whether a thought is
// finished). This extension owns which model, its keys and its failures; what to ask is the caller's.
// Settings (settings.ts: what /decision saved, else the environment), read at each use, so no restart:
//   DECISION_MODEL  clef-flash | clef | jev | off (the default); and the model's key (CLOUDFLARE_*, TYPESAFE_API_KEY)
// Nothing is checked on save: a key is judged when it's used. A refused one is remembered and not tried again until
// the settings change; the model is off meanwhile and /decision says why.
//   host.api.decision     current() -> {name, model?, problem?}: the model in use (none: off, or problem says why)
//                         ask(model, body, timeoutMs) -> answers by question name; throws a DecisionError
//                         (models/types.ts: code, and reason in words). The newest load wins, as team's does.
//   GET /decision/settings  for the /decision sheet (browser.js): {values: {NAME: {value?, from: "saved" | "env" |
//                         null}} (no key's value ever), problems: {decision?: {text, at}}}
//   page message          decision_save {changes: {NAME: value | null}} (null: forget the saved one) -> event
//                         "decision" {step: "saved"} | {step: "error", text}
//   (no settings route or page message with CHALKY_LOGIN=off: hosted, the platform supplies the model)
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ask, current } from "./models/index.ts";
import { NAMES, SECRETS, problems, save, setting, source } from "./settings.ts";

const host = (globalThis as any).chalky;
host.api.decision = { current, ask };

export default function (_pi: ExtensionAPI) {
  if (process.env.CHALKY_LOGIN === "off") return;

  host.routes.set("/decision/settings", (_req: any, res: any) => res.writeHead(200, { "content-type": "application/json" })
    .end(JSON.stringify({
      values: Object.fromEntries(NAMES.map((n) => [n, { from: source(n), ...(SECRETS.has(n) ? {} : { value: setting(n) }) }])),
      problems: Object.fromEntries(problems()),
    })));

  host.pageHandlers.set("decision", (msg: any) => {
    if (msg.type !== "decision_save") return;
    try { save(msg.changes ?? {}); host.broadcast("decision", { step: "saved" }); }
    catch (e: any) { host.broadcast("decision", { step: "error", text: e.message }); }
  });
}
