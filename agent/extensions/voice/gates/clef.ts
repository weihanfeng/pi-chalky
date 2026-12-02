// Cloudflare's Clef decision models on Workers AI: clef-flash (9B, fast) and clef (27B). The System One API, at
// Cloudflare's run endpoint, its answer wrapped in {result, success, errors, messages}.
// Settings (../settings.ts): CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN (a token with Workers AI permission).
import { setting } from "../settings.ts";
import { byStatus, gateError, type Gate } from "./types.ts";

export default (model: "clef" | "clef-flash"): Gate => ({
  label: "Cloudflare",
  problem: () => setting("CLOUDFLARE_ACCOUNT_ID") && setting("CLOUDFLARE_API_TOKEN") ? null
    : "Cloudflare's decision model needs an account ID and an API token",

  async ask(body, signal) {
    const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${setting("CLOUDFLARE_ACCOUNT_ID")}/ai/run/@cf/cloudflare/${model}`, {
      method: "POST", signal, body: JSON.stringify({ model, ...body }),
      headers: { authorization: `Bearer ${setting("CLOUDFLARE_API_TOKEN")}`, "content-type": "application/json" } });
    const data: any = await r.json().catch(() => ({}));
    // a wrong account ID is a 404 or 403: to the user, the same as a refused token
    if (!r.ok || !data.success) throw gateError(r.status === 404 ? "auth" : byStatus(r.status),
      `${model}: ${r.status} ${data.errors?.map((e: any) => e.message).join("; ") ?? ""}`.trim());
    return data.result.answers;
  },
});
