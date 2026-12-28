// The gate (the "decision model" on the page): at each pause in speech, whether what was said since the last send is
// ready for the agent. A decision model answers one question (a choice: send, wait or drop), so a pause mid-thought
// doesn't cost the agent a turn and filler never reaches it. The session (../session.ts) asks it and keeps the safety rules (a time limit, send on
// error). Gates differ only in where the question goes (endpoint, key, envelope), so each file here is that alone;
// they all speak the System One API (TypeSafe's, which Cloudflare's Clef copies).
// Setting (../settings.ts): VOICE_GATE = clef-flash | clef | jev | systemone (any System One endpoint, e.g. LiteLLM)
// | off (the default: every pause sends), and each gate's own key. A failure throws a GateError: its code says what kind (auth: key refused; quota: out of credit or
// allowance; late: past TIMEOUT_MS; network, provider: likely a one-off), for the session to decide what to do.
import { setting } from "../settings.ts";
import clef from "./clef.ts";
import jev from "./jev.ts";
import systemone from "./systemone.ts";
import { gateError, type Gate, type Verdict } from "./types.ts";

export { reason, type Gate, type GateError, type Verdict } from "./types.ts";

export const gates: Record<string, Gate> = { "clef-flash": clef("clef-flash"), clef: clef("clef"), jev, systemone };

const TIMEOUT_MS = 1000;  // later than this, the pause just sends: a slow gate is worse than none
const DROP_P = 0.6;       // dropping someone's words is worse than one wasted turn: only when it's clear

const QUESTION = {
  type: "choice",
  instructions: "pending_words is what the user just said aloud to Chalky, an assistant that builds what they describe "
    + "on a board, transcribed. They paused. Should pending_words go to Chalky now?",
  criteria: {
    send: "A complete request, idea or fact Chalky can act on",
    wait: "Cut off mid-thought: the sentence or idea isn't finished, more is coming",
    drop: "Only filler or noise, like um, okay, hmm, with nothing to act on",
  },
};

export function configuredGate(): { name: string; gate?: Gate; problem?: string } {
  const name = setting("VOICE_GATE") || "off";
  if (name === "off") return { name };
  const gate = gates[name];
  if (!gate) return { name, problem: `VOICE_GATE=${name}: no such gate (${Object.keys(gates).join(", ")}, off)` };
  const problem = gate.problem();
  return problem ? { name, problem } : { name, gate };
}

// The verdict on pending (said since the last send), with the last message sent for context. Throws on any failure.
export async function decide(gate: Gate, pending: string, lastSent: string): Promise<Verdict> {
  let answers;
  try {
    answers = await gate.ask({ state: { pending_words: pending, last_sent_message: lastSent }, questions: { ready: QUESTION } },
      AbortSignal.timeout(TIMEOUT_MS));
  } catch (e: any) {
    if (e.name === "TimeoutError") throw gateError("late", `no answer within ${TIMEOUT_MS} ms`);
    throw e.code ? e : gateError("network", e.message);
  }
  const { choice, probabilities } = answers?.ready ?? {};
  if (choice === "send") return "send";
  if (choice === "drop" && probabilities.drop >= DROP_P) return "drop";
  if (choice === "drop" || choice === "wait") return "wait";
  throw gateError("provider", `no answer (${JSON.stringify(answers).slice(0, 200)})`);
}
