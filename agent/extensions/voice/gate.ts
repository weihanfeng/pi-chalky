// The gate: at each pause in speech, whether what was said since the last send is ready for the agent, asked of the
// decision model (the decision extension) as one choice: send, wait or drop. So a pause mid-thought doesn't cost the
// agent a turn, and filler never reaches it. The session (session.ts) asks it and keeps the safety rules (send on
// any failure, and off for the session once the model is refused or keeps being late).
import type { DecisionError } from "../decision/models/types.ts";

export type Verdict = "send" | "wait" | "drop";
export type Judge = (pending: string, lastSent: string) => Promise<Verdict>;  // throws a DecisionError
type Ask = (body: object, timeoutMs: number) => Promise<Record<string, any>>;  // the decision model's answers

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

// The verdict on pending (said since the last send), with the last message sent for context
export const judge = (ask: Ask): Judge => async (pending, lastSent) => {
  const answers = await ask({ state: { pending_words: pending, last_sent_message: lastSent }, questions: { ready: QUESTION } }, TIMEOUT_MS);
  const { choice, probabilities } = answers?.ready ?? {};
  if (choice === "send") return "send";
  if (choice === "drop" && probabilities.drop >= DROP_P) return "drop";
  if (choice === "drop" || choice === "wait") return "wait";
  const error: DecisionError = Object.assign(new Error(`no answer (${JSON.stringify(answers).slice(0, 200)})`),
    { code: "provider" as const, reason: "the decision model gave no answer" });
  throw error;
};
