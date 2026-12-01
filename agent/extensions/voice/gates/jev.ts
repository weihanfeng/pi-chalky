// TypeSafe's Jev decision model: the System One API at its home (docs.typesafe.ai), the answer as is.
// Settings: TYPESAFE_API_KEY. Pinned to a version: thresholds are tuned against one, and jev-latest moves.
import type { Gate } from "./index.ts";

const MODEL = "jev-1.14.0";

const gate: Gate = {
  problem: () => process.env.TYPESAFE_API_KEY ? null : "VOICE_GATE=jev needs TYPESAFE_API_KEY",

  async ask(body, signal) {
    const r = await fetch("https://api.typesafe.ai/v1/systemone", {
      method: "POST", signal, body: JSON.stringify({ model: MODEL, ...body }),
      headers: { authorization: `Bearer ${process.env.TYPESAFE_API_KEY}`, "content-type": "application/json" } });
    const data: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`jev: ${r.status} ${typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail ?? "")}`);
    return data.answers;
  },
};

export default gate;
