// The page side of the voice extension: a microphone button left of the send button. Click and talk; click again to
// stop. What you say goes to the agent picked in the line at each pause where the thought is done (the server's gate
// decides, if it has one; filler it drops just fades), so the board changes as you talk. Sent as {type: "voice"}: what
// you say while the agent works joins one waiting message (the voice extension's index.ts).
// The hint that it's listening is the message line itself: its underline breathes with your voice (wide when loud,
// a short line in the middle when quiet), and your words show in the line as they're heard, faint until settled,
// then fade once sent. /voice/voice.js does the listening (the server's provider, or the browser's recognition).
// When something doesn't work it says so in a notice (top right), once per page load: a warning when voice goes on
// without it (the browser's recognition instead of the server's; no decision model), an error when it can't; each
// offers to fix it: "Fix in /voice" (the settings sheet: settings.js) or, for the decision model, "Fix in /decision"
// (the decision extension's sheet).
import voice from "/voice/voice.js";
import voiceSettings from "/voice/settings.js";

const MIC = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" ' +
  'stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';

const CSS = `
  #f button.mic.on { color: var(--accent); background: rgba(0, 113, 227, 0.1); border-color: transparent; }
  #f .breath { position: absolute; left: 0; right: 0; bottom: -1px; height: 2px; border-radius: 2px; pointer-events: none;
               background: var(--accent); opacity: 0; transform: scaleX(0); transition: transform 0.12s linear, opacity 0.3s; }
  #f.listening .breath { opacity: calc(0.35 + 0.65 * var(--level)); transform: scaleX(calc(0.12 + 0.88 * var(--level))); }
  #f.listening #text, #f.listening #text::placeholder { color: transparent; caret-color: transparent; }
  #f .heard { position: absolute; overflow: hidden; white-space: nowrap; pointer-events: none; font-size: 16.5px;
              padding: 4px 0; box-sizing: border-box; color: var(--text); transition: opacity 0.8s 0.4s; }
  #f .heard .tent { color: var(--muted); }
  #f .heard.sent { opacity: 0; }
  @media (prefers-reduced-motion: reduce) { #f.listening .breath { transform: none; } }
  #notices .voice-say { display: flex; gap: 8px; flex: 1 1 220px; }
  #notices .voice-say::before { content: ""; width: 7px; height: 7px; border-radius: 50%; margin-top: 6px; flex: none; background: #d98a1a; }
  #notices .voice-say.bad::before { background: var(--danger); }`;

export default function (page) {
  const form = document.getElementById("f"), input = document.getElementById("text");
  const button = document.createElement("button");
  button.type = "button";  // in the form: not a send
  button.className = "mic";
  button.dataset.name = "dictate";
  button.title = "Talk";
  button.innerHTML = MIC;
  input.after(button);
  const breath = document.createElement("i"), heard = document.createElement("div");
  breath.className = "breath";
  heard.className = "heard";
  form.append(breath, heard);
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.append(style);
  const settings = voiceSettings(page);

  const told = new Set();  // each problem once per page load
  async function tell(message, bad, where) {  // where: the sheet that fixes it ("voice" or "decision"), if any
    if (told.has(message)) return;
    told.add(message);
    const say = Object.assign(document.createElement("span"), { className: `voice-say${bad ? " bad" : ""}`, textContent: message });
    const sheet = where && (where === "voice" ? settings : await page.use("decision"));
    const fix = sheet && await sheet.available && Object.assign(document.createElement("button"), { className: "go", textContent: `Fix in /${where}` });
    const notice = page.notice(fix ? [say, fix] : say);
    if (fix) fix.onclick = () => { notice.close(); sheet.open(); };
  }

  let session = null, said = "", partials = new Map();  // said: this turn's settled words; partials: seg -> words

  // the line: over the input, which is blanked while listening (it keeps what was typed before)
  function show(gone = "") {  // gone: words just sent or dropped, shown fading instead
    heard.style.left = `${input.offsetLeft}px`; heard.style.top = `${input.offsetTop}px`;
    heard.style.width = `${input.offsetWidth}px`; heard.style.height = `${input.offsetHeight}px`;
    const tent = document.createElement("span");
    tent.className = "tent";
    tent.textContent = [...partials.values()].join(" ");
    heard.replaceChildren(gone || join(input.value, said), " ", tent);
    heard.classList.toggle("sent", !!gone);
    heard.scrollLeft = heard.scrollWidth;  // the newest words
  }
  const join = (...parts) => parts.map((p) => p.trim()).filter(Boolean).join(" ");

  function on(e) {
    if (e.type === "level") form.style.setProperty("--level", Math.min(1, e.level * 8).toFixed(2));
    else if (e.type === "partial") { partials.set(e.seg, e.text); show(); }
    else if (e.type === "final") { partials.delete(e.seg); said = join(said, e.text); show(); }
    else if (e.type === "turn_end" && said) {
      const text = join(input.value, said);
      page.send({ type: "voice", to: document.getElementById("to").value || "main", text });
      input.value = ""; said = "";
      show(text);
    } else if (e.type === "drop") { const text = said; said = ""; show(text); }  // filler: faded, not sent
    else if (e.type === "warning") tell(e.message, false, e.source);
    else if (e.type === "error") tell(e.code === "audio" ? `Voice can't use the microphone: ${e.message.replace(/^microphone: /, "")}` : e.message, true, e.code !== "audio" && "voice");
    else if (e.type === "state" && e.state === "off") {
      if (said) input.value = join(input.value, said);  // heard but not sent (it stopped mid-thought): left to send
      session = null; said = ""; partials.clear();
      form.classList.remove("listening");
      button.classList.remove("on");
      button.title = "Talk";
      heard.replaceChildren();
    }
  }

  button.addEventListener("click", async () => {
    if (session) return session.stop();
    if (form.classList.contains("listening")) return;  // still starting
    form.style.setProperty("--level", "0");
    form.classList.add("listening");
    button.classList.add("on");
    button.title = "Stop listening";
    show();
    session = await voice.listen({ onEvent: on });
    if (!session && form.classList.contains("listening")) on({ type: "state", state: "off" });  // didn't start (a screenshot)
  });
}
