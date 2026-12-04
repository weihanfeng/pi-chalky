// What every decision model is (index.ts lists them), and how a call to one fails.
export interface Model {
  label: string;                                             // its maker's name in messages to the user
  problem(): string | null;                                  // what its settings lack, if anything
  ask(body: object, signal: AbortSignal): Promise<any>;      // a System One request -> its answers
}

// code: auth (key refused), quota (out of credit or allowance), late (past the caller's time limit), network,
// provider (likely a one-off); reason: what it means to the user, in words
export type DecisionError = Error & { code: "auth" | "quota" | "late" | "network" | "provider"; reason?: string };
export const fail = (code: DecisionError["code"], message: string): DecisionError => Object.assign(new Error(message), { code });

// a refused request's status, as a code
export const byStatus = (status: number): DecisionError["code"] =>
  status === 401 || status === 403 ? "auth" : status === 402 || status === 429 ? "quota" : "provider";

// What a failure means to the user, in words: "Cloudflare didn't accept the API token"
export function reason(model: Model, e: DecisionError) {
  const cloudflare = model.label === "Cloudflare";
  if (e.code === "auth") return `${model.label} didn't accept the ${cloudflare ? "account ID or API token" : "API key"}`;
  if (e.code === "quota") return `${model.label} says the account is over its limit`
    + (cloudflare ? " (on the free plan, the daily allowance resets each day)" : " or out of credit");
  if (e.code === "late") return "it's answering too slowly right now";
  return `${model.label} had a problem (${e.message})`;
}
