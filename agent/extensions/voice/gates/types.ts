// What every gate is (index.ts lists them, and says what they're for), and how they fail.
export type Verdict = "send" | "wait" | "drop";

export interface Gate {
  label: string;                                             // its maker's name in messages to the user
  problem(): string | null;                                  // what its settings lack, if anything
  ask(body: object, signal: AbortSignal): Promise<any>;      // a System One request -> its answers
}

export type GateError = Error & { code: "auth" | "quota" | "late" | "network" | "provider" };
export const gateError = (code: GateError["code"], message: string): GateError => Object.assign(new Error(message), { code });

// a refused request's status, as a code
export const byStatus = (status: number): GateError["code"] =>
  status === 401 || status === 403 ? "auth" : status === 402 || status === 429 ? "quota" : "provider";

// What a failure means to the user, in words: "Cloudflare didn't accept the API token"
export function reason(gate: Gate, e: GateError) {
  const cloudflare = gate.label === "Cloudflare";
  if (e.code === "auth") return `${gate.label} didn't accept the ${cloudflare ? "account ID or API token" : "API key"}`;
  if (e.code === "quota") return `${gate.label} says the account is over its limit`
    + (cloudflare ? " (on the free plan, the daily allowance resets each day)" : " or out of credit");
  if (e.code === "late") return "it's answering too slowly right now";
  return `${gate.label} had a problem (${e.message})`;
}
