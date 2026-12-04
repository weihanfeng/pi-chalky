// The page side of the decision extension: the /decision sheet (the page's settings sheet, /page/sheet.js), which
// decision model, if any, and its keys. Saved with decision_save; a key is judged when it's used. Offered to the
// other browser parts as "decision" ({open, available}), so a notice about the model can say "Fix in /decision".
import sheet from "/page/sheet.js";

const CLOUDFLARE = [
  { name: "CLOUDFLARE_ACCOUNT_ID", label: "Account ID", required: true, mono: true, hint: "Cloudflare dashboard: Account home → ⋯ → Copy account ID" },
  { name: "CLOUDFLARE_API_TOKEN", label: "API token", secret: true, required: true,
    hint: "dash.cloudflare.com/profile/api-tokens → Create Token → Workers AI" },
];
const PARTS = [
  { key: "DECISION_MODEL", title: "Decision model", part: "decision", default: "off", choices: [
    { id: "off", name: "Off", how: "voice sends at every pause" },
    { id: "clef-flash", name: "Cloudflare Clef-flash", how: "fast · free daily allowance", fields: CLOUDFLARE },
    { id: "clef", name: "Cloudflare Clef", how: "larger, slower", fields: CLOUDFLARE },
    { id: "jev", name: "TypeSafe Jev", how: "paid", fields: [
      { name: "TYPESAFE_API_KEY", label: "API key", secret: true, required: true, hint: "console.typesafe.ai → Keys" }] },
  ] },
];

export default function (page) {
  page.provide("decision", sheet(page, {
    name: "decision", title: "Decision model settings", parts: PARTS, savedText: "Saved. Used from its next decision.",
    description: "Set up the decision model: a fast check, e.g. whether you've finished a thought when you talk",
  }));
}
