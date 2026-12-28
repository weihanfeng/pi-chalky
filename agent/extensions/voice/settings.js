// The /voice sheet (browser.js sets it up): which voice service turns speech into words, and which decision model,
// if any, says when a thought is finished, with their keys. A dialog in the middle of the page, as /login's is (a
// click on the backdrop, Esc or ✕ closes it). Each choice shows its own fields when picked. Save sends only what
// changed (voice_save); nothing is checked then: a key is judged when the mic uses it, and a refusal shows here
// ("Didn't work at 14:02: ...") until the settings change. Keys typed here go to the server once and never come
// back: a stored one shows as "saved" (or "from environment"), with Replace and Remove.
// No /voice where the server has no /voice/settings (CHALKY_LOGIN=off: hosted).
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const CLOUDFLARE = [
  { name: "CLOUDFLARE_ACCOUNT_ID", label: "Account ID", required: true, hint: "Cloudflare dashboard: Account home → ⋯ → Copy account ID" },
  { name: "CLOUDFLARE_API_TOKEN", label: "API token", secret: true, required: true,
    hint: "dash.cloudflare.com/profile/api-tokens → Create Token → Workers AI" },
];
const PARTS = [
  { key: "STT_PROVIDER", title: "Voice", part: "voice", choices: [
    { id: "browser", name: "Browser's own", how: "free · Chrome, Edge, Safari" },
    { id: "deepgram", name: "Deepgram", how: "words appear as you speak", fields: [
      { name: "DEEPGRAM_API_KEY", label: "API key", secret: true, required: true, hint: "console.deepgram.com → API Keys" }] },
    { id: "openai-batch", name: "OpenAI-style endpoint", how: "a piece at each pause", fields: [
      { name: "STT_BASE_URL", label: "Base URL", required: true, placeholder: "https://api.openai.com/v1" },
      { name: "STT_API_KEY", label: "API key", secret: true },
      { name: "STT_MODEL", label: "Model", placeholder: "whisper-1" }] },
  ] },
  { key: "VOICE_GATE", title: "Decision model", part: "decision", choices: [
    { id: "off", name: "Off", how: "every pause sends" },
    { id: "clef-flash", name: "Cloudflare Clef-flash", how: "fast · free daily allowance", fields: CLOUDFLARE },
    { id: "clef", name: "Cloudflare Clef", how: "larger, slower", fields: CLOUDFLARE },
    { id: "jev", name: "TypeSafe Jev", how: "paid", fields: [
      { name: "TYPESAFE_API_KEY", label: "API key", secret: true, required: true, hint: "console.typesafe.ai → Keys" }] },
    { id: "systemone", name: "System One endpoint", how: "e.g. LiteLLM", fields: [
      { name: "VOICE_GATE_BASE_URL", label: "Base URL", required: true, placeholder: "http://localhost:4000/v1" },
      { name: "VOICE_GATE_API_KEY", label: "API key", secret: true },
      { name: "VOICE_GATE_MODEL", label: "Model", required: true, hint: "The route's name, e.g. a Jev or Clef route" }] },
  ] },
];

const CSS = `
  #voice-sheet { width: min(480px, calc(100vw - 32px)); max-height: 80vh; padding: 0; box-sizing: border-box; color: var(--text);
                 background: var(--glass-strong); backdrop-filter: var(--blur); -webkit-backdrop-filter: var(--blur);
                 border: 1px solid var(--edge); border-radius: var(--radius); box-shadow: var(--shadow); overflow: hidden; font-size: 13px; }
  #voice-sheet[open] { display: flex; flex-direction: column; }
  #voice-sheet::backdrop { background: rgba(0, 0, 0, .08); }
  #voice-sheet:focus { outline: none; }
  #voice-sheet .head { display: flex; align-items: center; padding: 12px 14px; border-bottom: 1px solid var(--line); font-weight: 600; }
  #voice-sheet .head .x { margin-left: auto; border: 0; background: none; color: var(--muted); font-size: 15px; cursor: pointer; }
  #voice-sheet .body { flex: 1; min-height: 0; overflow-y: auto; padding: 10px 14px 14px; display: grid; gap: 10px; align-content: start;
                       grid-auto-rows: max-content; }  /* rows keep their height: the body scrolls, not each list */
  #voice-sheet .group { font-size: 10.5px; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); margin: 4px 0 -4px; }
  #voice-sheet .rows { display: grid; border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
  #voice-sheet .row { display: grid; gap: 7px; padding: 8px 10px; }
  #voice-sheet .row + .row { border-top: 1px solid var(--line); }
  #voice-sheet .pick { display: flex; align-items: center; gap: 10px; cursor: pointer; }
  #voice-sheet .row:not(.on) .pick:hover { color: var(--accent); }
  #voice-sheet .radio { width: 14px; height: 14px; border-radius: 50%; border: 1.5px solid var(--muted); flex: none; box-sizing: border-box; }
  #voice-sheet .row.on .radio { border: 4.5px solid var(--accent); }
  #voice-sheet .how { margin-left: auto; font-size: 11px; color: var(--muted); white-space: nowrap; }
  #voice-sheet .field { display: grid; grid-template-columns: 80px minmax(0, 1fr); gap: 4px 8px; align-items: center; margin-left: 24px; }
  #voice-sheet .field > span:first-child { font-size: 12px; color: var(--soft); }
  #voice-sheet .field .hint { grid-column: 2; font-size: 11px; color: var(--muted); }
  #voice-sheet input { font: inherit; color: var(--text); background: rgba(255, 255, 255, .9); border: 1px solid var(--line);
                       border-radius: 8px; padding: 6px 9px; outline: none; min-width: 0; }
  #voice-sheet input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px rgba(0, 113, 227, .12); }
  #voice-sheet input[type=password], #voice-sheet input.mono { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 12.5px; }
  #voice-sheet .kept { display: flex; align-items: center; gap: 8px; font-size: 12px; }
  #voice-sheet .chip { font-size: 10.5px; padding: 1px 8px; border-radius: 99px; background: rgba(52, 199, 89, .14); color: #1f8a3e; }
  #voice-sheet .chip.env { background: var(--hover); color: var(--soft); }
  #voice-sheet .link { border: 0; background: none; padding: 0; font: inherit; color: var(--accent); cursor: pointer; }
  #voice-sheet .problem { margin-left: 24px; color: var(--danger); font-size: 12px; }
  #voice-sheet .foot { display: flex; align-items: center; gap: 8px; padding: 10px 14px; border-top: 1px solid var(--line); }
  #voice-sheet .foot .say { margin-right: auto; font-size: 12px; }
  #voice-sheet .foot .say.ok { color: #1f8a3e; }
  #voice-sheet .foot .say.error { color: var(--danger); }
  #voice-sheet .btn { border: 0; border-radius: 9px; padding: 7px 14px; font: 500 13px inherit; font-family: inherit; cursor: pointer;
                      background: var(--hover); color: var(--text); }
  #voice-sheet .btn.primary { background: var(--accent); color: #fff; }`;

export default function (page) {
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.append(style);
  const sheet = document.createElement("dialog");
  sheet.id = "voice-sheet";
  document.body.append(sheet);
  sheet.onclick = (e) => { if (e.target === sheet) sheet.close(); };

  // the sheet's state while open: what's stored (from the server), and what's been changed here
  let stored = null, picked = {}, typed = {}, removing = new Set(), replacing = new Set(), said = null;

  const value = (name) => name in typed ? typed[name] : stored.values[name]?.value ?? "";
  const has = (name) => name in typed ? !!typed[name].trim() : !!stored.values[name]?.from && !removing.has(name);

  function draw() {
    const time = (at) => new Date(at).toTimeString().slice(0, 5);
    sheet.innerHTML = `<div class="head">Voice settings<button class="x" title="Close">✕</button></div>
      <div class="body">${PARTS.map((part) => `<div class="group">${part.title}</div><div class="rows">${part.choices.map((c) => {
        const on = picked[part.key] === c.id, problem = stored.problems[part.part];
        return `<div class="row${on ? " on" : ""}"><div class="pick" data-key="${part.key}" data-id="${c.id}"><span class="radio"></span>${esc(c.name)}
          <span class="how">${esc(c.how ?? "")}</span></div>
          ${on ? (c.fields ?? []).map(field).join("") : ""}
          ${on && problem && c.id === saved(part.key) ? `<div class="problem">Didn't work at ${time(problem.at)}: ${esc(problem.text)}.</div>` : ""}</div>`;
      }).join("")}</div>`).join("")}</div>
      <div class="foot"><span class="say ${said?.ok ? "ok" : "error"}">${esc(said?.text ?? "")}</span>
        ${said?.ok ? `<button class="btn primary done">Done</button>` : `<button class="btn cancel">Cancel</button><button class="btn primary save">Save</button>`}</div>`;
    sheet.querySelector(".x").onclick = () => sheet.close();
    sheet.querySelector(".cancel")?.addEventListener("click", () => sheet.close());
    sheet.querySelector(".done")?.addEventListener("click", () => sheet.close());
    sheet.querySelector(".save")?.addEventListener("click", saveAll);
    for (const el of sheet.querySelectorAll(".pick")) el.onclick = () => { picked[el.dataset.key] = el.dataset.id; said = null; draw(); };
    for (const el of sheet.querySelectorAll("input")) el.oninput = () => { typed[el.name] = el.value; said = null; };
    for (const el of sheet.querySelectorAll("[data-act]")) el.onclick = () => {
      const { act, name } = el.dataset;
      if (act === "replace") replacing.add(name);
      if (act === "remove") removing.add(name);
      if (act === "keep") removing.delete(name);
      said = null;
      draw();
      if (act === "replace") sheet.querySelector(`input[name="${name}"]`)?.focus();
    };
  }
  const saved = (key) => stored.values[key]?.value || (key === "STT_PROVIDER" ? "browser" : "off");

  function field(f) {
    const from = stored.values[f.name]?.from, input = (type) => `<input type="${type}" name="${f.name}" autocomplete="off"
      class="${f.name === "CLOUDFLARE_ACCOUNT_ID" ? "mono" : ""}" placeholder="${esc(f.placeholder ?? (f.secret ? "Paste it here" : ""))}"
      value="${esc(f.secret ? typed[f.name] ?? "" : value(f.name))}">`;
    let control;
    if (f.secret && from && !replacing.has(f.name) && !(f.name in typed))
      control = removing.has(f.name) ? `<div class="kept">Removed when you save · <button class="link" data-act="keep" data-name="${f.name}">Keep it</button></div>`
        : `<div class="kept"><span class="chip${from === "env" ? " env" : ""}">${from === "env" ? "from environment" : "saved"}</span>
           <button class="link" data-act="replace" data-name="${f.name}">Replace</button>
           ${from === "saved" ? `· <button class="link" data-act="remove" data-name="${f.name}">Remove</button>` : ""}</div>`;
    else control = input(f.secret ? "password" : "text");
    const note = !f.secret && from === "env" && !(f.name in typed) ? "From the environment" : f.hint;
    return `<label class="field"><span>${esc(f.label)}</span>${control}${note ? `<span class="hint">${esc(note)}</span>` : ""}</label>`;
  }

  function saveAll() {
    const changes = {};
    for (const part of PARTS) {
      const choice = part.choices.find((c) => c.id === picked[part.key]);
      for (const f of choice.fields ?? []) {
        if (f.required && !has(f.name)) { said = { text: `${choice.name} needs ${f.label === "API key" ? "an" : "a"} ${f.label}.` }; return draw(); }
        if (f.name in typed && (f.secret ? typed[f.name].trim() : typed[f.name].trim() !== (stored.values[f.name]?.value ?? "")))
          changes[f.name] = typed[f.name].trim() || null;
        if (removing.has(f.name)) changes[f.name] = null;
      }
      if (picked[part.key] !== saved(part.key)) changes[part.key] = picked[part.key];
    }
    if (picked.STT_PROVIDER === "deepgram" && stored.values.STT_MODEL?.from === "saved") changes.STT_MODEL = null;  // a model of the endpoint's
    page.send({ type: "voice_save", changes });
  }

  page.on("voice", async (ev) => {
    if (!sheet.open) return;
    if (ev.step === "error") { said = { text: ev.text }; return draw(); }
    if (ev.step === "saved") { await load(); said = { ok: true, text: "Saved. Used from your next mic click." }; draw(); }
  });

  async function load() {
    stored = await fetch("/voice/settings").then((r) => r.json());
    picked = { STT_PROVIDER: saved("STT_PROVIDER"), VOICE_GATE: saved("VOICE_GATE") };
    if (!stored.values.STT_PROVIDER?.value && stored.values.STT_BASE_URL?.value) picked.STT_PROVIDER = "openai-batch";  // as the server reads it
    typed = {}; removing = new Set(); replacing = new Set();
  }

  async function open() {
    await load();
    said = null;
    draw();
    if (!sheet.open) sheet.showModal();
  }

  // /voice only where the server has the settings (not hosted)
  const available = fetch("/voice/settings", { method: "HEAD" }).then((r) => r.ok).catch(() => false);
  available.then((ok) => ok && page.command("voice", open, "Set up voice and the decision model"));
  return { open, available };
}
