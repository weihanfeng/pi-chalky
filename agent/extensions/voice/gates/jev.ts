// TypeSafe's Jev decision model: the System One API at its home (docs.typesafe.ai), the answer as is.
// Settings (../settings.ts): TYPESAFE_API_KEY. Pinned to a version: thresholds are tuned against one, and jev-latest moves.
import { setting } from "../settings.ts";
import { byStatus, gateError, type Gate } from "./types.ts";

const MODEL = "jev-1.14.0";

const gate: Gate = {
  label: "TypeSafe",
  problem: () => setting("TYPESAFE_API_KEY") ? null : "TypeSafe's decision model needs an API key",

  async ask(body, signal) {
    const r = await fetch("https://api.typesafe.ai/v1/systemone", {
      method: "POST", signal, body: JSON.stringify({ model: MODEL, ...body }),
      headers: { authorization: `Bearer ${setting("TYPESAFE_API_KEY")}`, "content-type": "application/json" } });
    const data: any = await r.json().catch(() => ({}));
    if (!r.ok) throw gateError(byStatus(r.status), `jev: ${r.status} ${typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail ?? "")}`);
    return data.answers;
  },
};

export default gate;
