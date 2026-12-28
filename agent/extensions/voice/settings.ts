// Voice settings: what /voice saved, else the environment (so a developer's .env or shell still works; what /voice
// saved wins). Saved in data/voice.json, readable by this user only: data/ isn't in the version history or the npm
// package. Read on every use (it's small), so a save applies from the next mic click, no restart.
// Also the problems seen with them: a refused key is remembered (in memory, so until a restart or the next save) and
// not tried again: the mic goes straight to its fallback, and /voice shows why.
import fs from "node:fs";
import path from "node:path";

export const NAMES = ["STT_PROVIDER", "STT_MODEL", "DEEPGRAM_API_KEY", "STT_BASE_URL", "STT_API_KEY",
  "VOICE_GATE", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", "TYPESAFE_API_KEY",
  "VOICE_GATE_BASE_URL", "VOICE_GATE_API_KEY", "VOICE_GATE_MODEL"];
export const SECRETS = new Set(["DEEPGRAM_API_KEY", "STT_API_KEY", "CLOUDFLARE_API_TOKEN", "TYPESAFE_API_KEY", "VOICE_GATE_API_KEY"]);

const host = () => (globalThis as any).chalky;  // absent in tests that load a provider alone: the environment only
const file = () => host() && path.join(host().data, "voice.json");

function saved(): Record<string, string> {
  try { return JSON.parse(fs.readFileSync(file(), "utf8")); } catch { return {}; }
}

export const setting = (name: string): string | undefined => saved()[name] || process.env[name] || undefined;
export const source = (name: string): "saved" | "env" | null => saved()[name] ? "saved" : process.env[name] ? "env" : null;

// changes: name -> value (null: forget the saved one, back to the environment's)
export function save(changes: Record<string, string | null>) {
  const now = saved();
  for (const [name, value] of Object.entries(changes)) {
    if (!NAMES.includes(name)) throw new Error(`no voice setting ${name}`);
    if (value === null || !String(value).trim()) delete now[name]; else now[name] = String(value).trim();
  }
  fs.writeFileSync(file(), JSON.stringify(now, null, 1) + "\n", { mode: 0o600 });
  problems().clear();  // new settings: worth trying again
}

// what went wrong, by part ("voice": speech to text, "decision": the decision model): {text, at, remember}
type Problem = { text: string; at: number; remember: boolean };
export function problems(): Map<string, Problem> {
  const h = host();
  if (!h) return ((globalThis as any).voiceProblems ??= new Map());
  if (!h.shared.has("voice-problems")) h.shared.set("voice-problems", new Map());
  return h.shared.get("voice-problems");
}
