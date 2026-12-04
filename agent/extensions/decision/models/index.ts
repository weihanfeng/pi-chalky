// The decision models: small, fast models that answer questions about a state as probabilities, with no text (the
// System One API: TypeSafe's, which Cloudflare's Clef copies). A request is {state, questions: {name: question}},
// each question a choice, score or yes/no; the answers come back by name. They differ only in where the request
// goes (endpoint, key, envelope), so each file here is that alone. Adding one: a file exporting a Model, listed below.
// Setting (../settings.ts): DECISION_MODEL = clef-flash | clef | jev | off (the default), and each model's own key.
import { problems, setting } from "../settings.ts";
import clef from "./clef.ts";
import jev from "./jev.ts";
import { fail, reason, type DecisionError, type Model } from "./types.ts";

export { reason, type DecisionError, type Model } from "./types.ts";

export const models: Record<string, Model> = { "clef-flash": clef("clef-flash"), clef: clef("clef"), jev };

export function configured(): { name: string; model?: Model; problem?: string } {
  const name = setting("DECISION_MODEL") || "off";
  if (name === "off") return { name };
  const model = models[name];
  if (!model) return { name, problem: `DECISION_MODEL=${name}: no such model (${Object.keys(models).join(", ")}, off)` };
  const problem = model.problem();
  return problem ? { name, problem } : { name, model };
}

// What's in use now: the configured model, unless its key was refused (then off until the settings change)
export function current(): { name: string; model?: Model; problem?: string } {
  const now = configured(), refused = problems().get("decision");
  return refused && now.model ? { name: now.name, problem: refused.text } : now;
}

// model's answers to a request, within timeoutMs. Throws a DecisionError with its reason in words; a refused key
// (auth, quota) is remembered, so current() is off until the settings change.
export async function ask(model: Model, body: object, timeoutMs: number): Promise<Record<string, any>> {
  try {
    return await model.ask(body, AbortSignal.timeout(timeoutMs));
  } catch (e: any) {
    const error: DecisionError = e.name === "TimeoutError" ? fail("late", `no answer within ${timeoutMs} ms`)
      : e.code ? e : fail("network", e.message);
    error.reason = reason(model, error);
    if (error.code === "auth" || error.code === "quota") problems().set("decision", { text: error.reason, at: Date.now() });
    throw error;
  }
}
