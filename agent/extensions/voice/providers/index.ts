// The speech-to-text providers (the events they all send: types.ts). Adding one: a file here exporting a Provider,
// listed below; tests/voice.mjs checks it keeps the rules.
import deepgram from "./deepgram.ts";
import openaiBatch from "./openai-batch.ts";
import { setting } from "../settings.ts";
import type { Provider } from "./types.ts";

export const providers: Record<string, Provider> = { deepgram, "openai-batch": openaiBatch };

// STT_PROVIDER (../settings.ts: /voice, else the environment), or by the older settings: STT_BASE_URL alone meant an
// OpenAI-style endpoint. "browser" (the default): none here, the page uses the browser's own speech recognition.
export function configured(): { name: string; provider?: Provider; model?: string; problem?: string } {
  const name = setting("STT_PROVIDER") || (setting("STT_BASE_URL") ? "openai-batch" : "browser");
  if (name === "browser") return { name };
  const provider = providers[name];
  if (!provider) return { name, problem: `STT_PROVIDER=${name}: no such provider (${Object.keys(providers).join(", ")}, browser)` };
  const problem = provider.problem();
  return problem ? { name, problem } : { name, provider, model: setting("STT_MODEL") || provider.model };
}
