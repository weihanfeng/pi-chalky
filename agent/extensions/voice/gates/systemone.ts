// Any System One endpoint: POST {VOICE_GATE_BASE_URL}/systemone, the answer as is. LiteLLM is one (its /v1/systemone
// serves Jev, Clef and others as routes, with a key's budget), so the decision model is picked where the routes are.
// Settings (../settings.ts): VOICE_GATE_BASE_URL (up to /v1), VOICE_GATE_API_KEY, VOICE_GATE_MODEL (the route).
import { setting } from "../settings.ts";
import { byStatus, gateError, type Gate } from "./types.ts";

const gate: Gate = {
  label: "the decision model's endpoint",
  problem: () => setting("VOICE_GATE_BASE_URL") && setting("VOICE_GATE_MODEL") ? null
    : "The System One endpoint needs a base URL and a model",

  async ask(body, signal) {
    const key = setting("VOICE_GATE_API_KEY");
    const r = await fetch(`${setting("VOICE_GATE_BASE_URL")!.replace(/\/$/, "")}/systemone`, {
      method: "POST", signal, body: JSON.stringify({ model: setting("VOICE_GATE_MODEL"), ...body }),
      headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), "content-type": "application/json" } });
    const data: any = await r.json().catch(() => ({}));
    // LiteLLM says a spent budget with a 422 and type budget_exceeded (keyproxy keeps it): out of credit
    const spent = data.error?.code === "budget_exceeded" || data.error?.type === "budget_exceeded";
    if (!r.ok) throw gateError(spent ? "quota" : byStatus(r.status), `systemone: ${r.status} ${data.error?.message ?? ""}`.trim());
    return data.answers;
  },
};

export default gate;
