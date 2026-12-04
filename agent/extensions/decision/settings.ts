// Decision model settings: what /decision saved, else the environment (so a developer's .env or shell still works;
// what /decision saved wins). Saved in data/decision.json, readable by this user only: data/ isn't in the version
// history or the npm package. Read on every use (it's small), so a save applies from the next use, no restart.
// Before this extension (v0.3.0) they were voice settings: VOICE_GATE is still read when DECISION_MODEL isn't set, and
// what /voice saved of them in data/voice.json moves here the first time this one is read.
// Also the problem seen with them: a refused key is remembered (in memory, so until a restart or the next save) and
// not tried again: the model is off meanwhile, and /decision shows why.
import fs from "node:fs";
import path from "node:path";

export const NAMES = ["DECISION_MODEL", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", "TYPESAFE_API_KEY"];
export const SECRETS = new Set(["CLOUDFLARE_API_TOKEN", "TYPESAFE_API_KEY"]);

const host = () => (globalThis as any).chalky;  // absent in tests that load a model alone: the environment only
const file = (name = "decision") => host() && path.join(host().data, `${name}.json`);
const read = (f: string) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return {}; } };
const write = (f: string, values: object) => fs.writeFileSync(f, JSON.stringify(values, null, 1) + "\n", { mode: 0o600 });

function saved(): Record<string, string> {
  if (!host()) return {};
  if (!fs.existsSync(file())) moveFromVoice();
  return read(file());
}

function moveFromVoice() {
  const voice = read(file("voice")), moved: Record<string, string> = {};
  for (const [old, name] of [["VOICE_GATE", "DECISION_MODEL"], ...NAMES.slice(1).map((n) => [n, n])])
    if (voice[old]) { moved[name] = voice[old]; delete voice[old]; }
  if (!Object.keys(moved).length) return;
  write(file(), moved);
  write(file("voice"), voice);
}

export const setting = (name: string): string | undefined =>
  saved()[name] || process.env[name] || (name === "DECISION_MODEL" ? process.env.VOICE_GATE : undefined) || undefined;
export const source = (name: string): "saved" | "env" | null => saved()[name] ? "saved" : setting(name) ? "env" : null;

// changes: name -> value (null: forget the saved one, back to the environment's)
export function save(changes: Record<string, string | null>) {
  const now = saved();
  for (const [name, value] of Object.entries(changes)) {
    if (!NAMES.includes(name)) throw new Error(`no decision model setting ${name}`);
    if (value === null || !String(value).trim()) delete now[name]; else now[name] = String(value).trim();
  }
  write(file(), now);
  problems().clear();  // new settings: worth trying again
}

// what went wrong ("decision": the only part, so /decision shows it as /voice shows its own): {text, at}
type Problem = { text: string; at: number };
export function problems(): Map<string, Problem> {
  const h = host();
  if (!h) return ((globalThis as any).decisionProblems ??= new Map());
  if (!h.shared.has("decision-problems")) h.shared.set("decision-problems", new Map());
  return h.shared.get("decision-problems");
}
