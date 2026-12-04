// The /voice sheet (browser.js sets it up; the form is the page's settings sheet, /page/sheet.js): which voice
// service turns speech into words, with its keys. Saved with voice_save; a key is judged when the mic uses it.
// The decision model that says when a thought is finished has its own sheet: /decision.
import sheet from "/page/sheet.js";

const PARTS = [
  { key: "STT_PROVIDER", title: "Voice", part: "voice", default: "browser", choices: [
    { id: "browser", name: "Browser's own", how: "free · Chrome, Edge, Safari" },
    { id: "deepgram", name: "Deepgram", how: "words appear as you speak", fields: [
      { name: "DEEPGRAM_API_KEY", label: "API key", secret: true, required: true, hint: "console.deepgram.com → API Keys" }] },
    { id: "openai-batch", name: "OpenAI-style endpoint", how: "a piece at each pause", fields: [
      { name: "STT_BASE_URL", label: "Base URL", required: true, placeholder: "https://api.openai.com/v1" },
      { name: "STT_API_KEY", label: "API key", secret: true },
      { name: "STT_MODEL", label: "Model", placeholder: "whisper-1" }] },
  ] },
];

export default (page) => sheet(page, {
  name: "voice", title: "Voice settings", description: "Set up voice: the service that turns speech into words",
  parts: PARTS, savedText: "Saved. Used from your next mic click.",
  // as the server reads it: STT_BASE_URL alone means an OpenAI-style endpoint
  pick: (picked, stored) => { if (!stored.values.STT_PROVIDER?.value && stored.values.STT_BASE_URL?.value) picked.STT_PROVIDER = "openai-batch"; },
  // a model saved for the endpoint isn't Deepgram's
  more: (changes, picked, stored) => { if (picked.STT_PROVIDER === "deepgram" && stored.values.STT_MODEL?.from === "saved") changes.STT_MODEL = null; },
});
