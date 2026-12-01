// Cloudflare's Clef decision models on Workers AI: clef-flash (9B, fast) and clef (27B). The System One API, at
// Cloudflare's run endpoint, its answer wrapped in {result, success, errors, messages}.
// Settings: CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN (a token with Workers AI permission).
import type { Gate } from "./index.ts";

export default (model: "clef" | "clef-flash"): Gate => ({
  problem: () => process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN ? null
    : `VOICE_GATE=${model} needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN`,

  async ask(body, signal) {
    const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/ai/run/@cf/cloudflare/${model}`, {
      method: "POST", signal, body: JSON.stringify({ model, ...body }),
      headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" } });
    const data: any = await r.json().catch(() => ({}));
    if (!r.ok || !data.success) throw new Error(`${model}: ${r.status} ${data.errors?.map((e: any) => e.message).join("; ") ?? ""}`.trim());
    return data.result.answers;
  },
});
