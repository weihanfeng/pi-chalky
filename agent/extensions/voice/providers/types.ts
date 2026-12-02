// What every speech-to-text provider does: turn a stream of audio into the same few events, so the session
// (../session.ts), the browser side (voice.js) and apps never see which provider it is.
// Audio in: 16 kHz mono 16-bit little-endian PCM, in frames of about 50 ms (the page's mic.js makes it).
// Events out (times in seconds from the start of that stream; the session makes them session-wide):
//   {type: "state", state: "speech"}            someone started speaking (optional: not every provider knows)
//   {type: "partial", seg, text}                a guess at segment seg so far; a later partial or final replaces it
//   {type: "final", seg, text, start, end}      segment seg's settled text; finals come in order and never overlap
//   {type: "turn_end"}                          the speaker paused: what came since the last turn_end is one thought
//   {type: "error", code, message, retry}       code: auth | quota | network | audio | provider; retry: worth
//                                               opening a new stream (the session does, replaying the last seconds)
export type SttEvent =
  | { type: "state"; state: "listening" | "speech" | "off" }
  | { type: "partial"; seg: string; text: string }
  | { type: "final"; seg: string; text: string; start: number; end: number }
  | { type: "turn_end" }
  | { type: "error"; code: "auth" | "quota" | "network" | "audio" | "provider"; message: string; retry: boolean };

export type Options = { model: string; language?: string; keyterms?: string[] };

export interface Stream {
  write(pcm: Buffer): void;  // one frame of audio
  finish(): Promise<void>;   // no more audio: resolves once the provider has sent its last events
  abort(): void;             // drop it now
}

export interface Provider {
  label: string;                                  // its name in messages to the user ("Deepgram")
  model: string;                                  // the default when STT_MODEL isn't set
  partials: boolean;                              // whether it sends partials (the page shows words as they come)
  problem(): string | null;                       // what its settings lack, if anything
  open(options: Options, emit: (e: SttEvent) => void): Promise<Stream>;  // rejects with an error event
}

// What an error means to the user, in words: "Deepgram didn't accept the API key"
export function reason(label: string, e: Extract<SttEvent, { type: "error" }>) {
  if (e.code === "auth") return `${label} didn't accept the API key`;
  if (e.code === "quota") return `${label} says the account is out of credit or over its limit`;
  if (e.code === "network") return `couldn't reach ${label}`;
  return `${label} had a problem (${e.message})`;
}

export const fail = (code: Extract<SttEvent, { type: "error" }>["code"], message: string, retry = false): SttEvent =>
  ({ type: "error", code, message, retry });
