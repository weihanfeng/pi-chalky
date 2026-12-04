// A settings sheet for an extension with services and keys to set up (/voice, /decision): a dialog in the middle of
// the page, as /login's is (a click on the backdrop, Esc or ✕ closes it). Each part is a list of choices; a choice
// shows its own fields when picked. Save sends only what changed; nothing is checked then: a key is judged when it's
// used, and a refusal shows under its choice ("Didn't work at 14:02: ...") until the settings change. Keys typed
// here go to the server once and never come back: a stored one shows as "saved" (or "from environment"), with
// Replace and Remove. An extension's browser.js imports it:
//   import sheet from "/page/sheet.js";
//   const { open, available } = sheet(page, { name, title, description, parts, savedText, pick?, more? })
//     name         the extension's: /name opens it; GET /name/settings -> {values: {NAME: {value?, from}}, problems:
//                  {part: {text, at}}}; sends {type: "name_save", changes: {NAME: value | null}}, then waits for event
//                  "name" {step: "saved"} | {step: "error", text}
//     parts        [{key: the setting naming the choice, title, part: its problems' key, default: its choice when
//                  unset, choices: [{id, name, how, fields?: [{name, label, secret?, required?, mono?, hint?, placeholder?}]}]}]
//     pick(picked, stored)  adjusts the choices shown as picked, after a load (e.g. as the server infers one)
//     more(changes, picked, stored)  adds to a save's changes
//   No /name where the server has no /name/settings (CHALKY_LOGIN=off: hosted); available says whether there is.
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const CSS = `
  .settings-sheet { width: min(480px, calc(100vw - 32px)); max-height: 80vh; padding: 0; box-sizing: border-box; color: var(--text);
                    background: var(--glass-strong); backdrop-filter: var(--blur); -webkit-backdrop-filter: var(--blur);
                    border: 1px solid var(--edge); border-radius: var(--radius); box-shadow: var(--shadow); overflow: hidden; font-size: 13px; }
  .settings-sheet[open] { display: flex; flex-direction: column; }
  .settings-sheet::backdrop { background: rgba(0, 0, 0, .08); }
  .settings-sheet:focus { outline: none; }
  .settings-sheet .head { display: flex; align-items: center; padding: 12px 14px; border-bottom: 1px solid var(--line); font-weight: 600; }
  .settings-sheet .head .x { margin-left: auto; border: 0; background: none; color: var(--muted); font-size: 15px; cursor: pointer; }
  .settings-sheet .body { flex: 1; min-height: 0; overflow-y: auto; padding: 10px 14px 14px; display: grid; gap: 10px; align-content: start;
                          grid-auto-rows: max-content; }  /* rows keep their height: the body scrolls, not each list */
  .settings-sheet .group { font-size: 10.5px; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); margin: 4px 0 -4px; }
  .settings-sheet .rows { display: grid; border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
  .settings-sheet .row { display: grid; gap: 7px; padding: 8px 10px; }
  .settings-sheet .row + .row { border-top: 1px solid var(--line); }
  .settings-sheet .pick { display: flex; align-items: center; gap: 10px; cursor: pointer; }
  .settings-sheet .row:not(.on) .pick:hover { color: var(--accent); }
  .settings-sheet .radio { width: 14px; height: 14px; border-radius: 50%; border: 1.5px solid var(--muted); flex: none; box-sizing: border-box; }
  .settings-sheet .row.on .radio { border: 4.5px solid var(--accent); }
  .settings-sheet .how { margin-left: auto; font-size: 11px; color: var(--muted); white-space: nowrap; }
  .settings-sheet .field { display: grid; grid-template-columns: 80px minmax(0, 1fr); gap: 4px 8px; align-items: center; margin-left: 24px; }
  .settings-sheet .field > span:first-child { font-size: 12px; color: var(--soft); }
  .settings-sheet .field .hint { grid-column: 2; font-size: 11px; color: var(--muted); }
  .settings-sheet input { font: inherit; color: var(--text); background: rgba(255, 255, 255, .9); border: 1px solid var(--line);
                          border-radius: 8px; padding: 6px 9px; outline: none; min-width: 0; }
  .settings-sheet input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px rgba(0, 113, 227, .12); }
  .settings-sheet input[type=password], .settings-sheet input.mono { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 12.5px; }
  .settings-sheet .kept { display: flex; align-items: center; gap: 8px; font-size: 12px; }
  .settings-sheet .chip { font-size: 10.5px; padding: 1px 8px; border-radius: 99px; background: rgba(52, 199, 89, .14); color: #1f8a3e; }
  .settings-sheet .chip.env { background: var(--hover); color: var(--soft); }
  .settings-sheet .link { border: 0; background: none; padding: 0; font: inherit; color: var(--accent); cursor: pointer; }
  .settings-sheet .problem { margin-left: 24px; color: var(--danger); font-size: 12px; }
  .settings-sheet .foot { display: flex; align-items: center; gap: 8px; padding: 10px 14px; border-top: 1px solid var(--line); }
  .settings-sheet .foot .say { margin-right: auto; font-size: 12px; }
  .settings-sheet .foot .say.ok { color: #1f8a3e; }
  .settings-sheet .foot .say.error { color: var(--danger); }
  .settings-sheet .btn { border: 0; border-radius: 9px; padding: 7px 14px; font: 500 13px inherit; font-family: inherit; cursor: pointer;
                         background: var(--hover); color: var(--text); }
  .settings-sheet .btn.primary { background: var(--accent); color: #fff; }`;

export default function (page, { name, title, description, parts, savedText, pick = () => {}, more = () => {} }) {
  if (!document.getElementById("settings-sheet-css")) {
    const style = Object.assign(document.createElement("style"), { id: "settings-sheet-css", textContent: CSS });
    document.head.append(style);
  }
  const sheet = document.createElement("dialog");
  sheet.className = "settings-sheet";
  document.body.append(sheet);
  sheet.onclick = (e) => { if (e.target === sheet) sheet.close(); };

  // the sheet's state while open: what's stored (from the server), and what's been changed here
  let stored = null, picked = {}, typed = {}, removing = new Set(), replacing = new Set(), said = null;

  const value = (n) => n in typed ? typed[n] : stored.values[n]?.value ?? "";
  const has = (n) => n in typed ? !!typed[n].trim() : !!stored.values[n]?.from && !removing.has(n);
  const saved = (part) => stored.values[part.key]?.value || part.default;

  function draw() {
    const time = (at) => new Date(at).toTimeString().slice(0, 5);
    sheet.innerHTML = `<div class="head">${esc(title)}<button class="x" title="Close">✕</button></div>
      <div class="body">${parts.map((part) => `<div class="group">${esc(part.title)}</div><div class="rows">${part.choices.map((c) => {
        const on = picked[part.key] === c.id, problem = stored.problems[part.part];
        return `<div class="row${on ? " on" : ""}"><div class="pick" data-key="${part.key}" data-id="${c.id}"><span class="radio"></span>${esc(c.name)}
          <span class="how">${esc(c.how ?? "")}</span></div>
          ${on ? (c.fields ?? []).map(field).join("") : ""}
          ${on && problem && c.id === saved(part) ? `<div class="problem">Didn't work at ${time(problem.at)}: ${esc(problem.text)}.</div>` : ""}</div>`;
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
      const { act, name: n } = el.dataset;
      if (act === "replace") replacing.add(n);
      if (act === "remove") removing.add(n);
      if (act === "keep") removing.delete(n);
      said = null;
      draw();
      if (act === "replace") sheet.querySelector(`input[name="${n}"]`)?.focus();
    };
  }

  function field(f) {
    const from = stored.values[f.name]?.from, input = (type) => `<input type="${type}" name="${f.name}" autocomplete="off"
      class="${f.mono ? "mono" : ""}" placeholder="${esc(f.placeholder ?? (f.secret ? "Paste it here" : ""))}"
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
    for (const part of parts) {
      const choice = part.choices.find((c) => c.id === picked[part.key]);
      for (const f of choice.fields ?? []) {
        if (f.required && !has(f.name)) { said = { text: `${choice.name} needs ${f.label === "API key" ? "an" : "a"} ${f.label}.` }; return draw(); }
        if (f.name in typed && (f.secret ? typed[f.name].trim() : typed[f.name].trim() !== (stored.values[f.name]?.value ?? "")))
          changes[f.name] = typed[f.name].trim() || null;
        if (removing.has(f.name)) changes[f.name] = null;
      }
      if (picked[part.key] !== saved(part)) changes[part.key] = picked[part.key];
    }
    more(changes, picked, stored);
    page.send({ type: `${name}_save`, changes });
  }

  page.on(name, async (ev) => {
    if (!sheet.open) return;
    if (ev.step === "error") { said = { text: ev.text }; return draw(); }
    if (ev.step === "saved") { await load(); said = { ok: true, text: savedText }; draw(); }
  });

  async function load() {
    stored = await fetch(`/${name}/settings`).then((r) => r.json());
    picked = Object.fromEntries(parts.map((part) => [part.key, saved(part)]));
    pick(picked, stored);
    typed = {}; removing = new Set(); replacing = new Set();
  }

  async function open() {
    await load();
    said = null;
    draw();
    if (!sheet.open) sheet.showModal();
  }

  const available = fetch(`/${name}/settings`, { method: "HEAD" }).then((r) => r.ok).catch(() => false);
  available.then((ok) => ok && page.command(name, open, description));
  return { open, available };
}
