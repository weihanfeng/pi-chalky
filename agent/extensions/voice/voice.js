// Voice input for apps: speech from the microphone, as text. An app imports it:
//   import voice from "/voice/voice.js";
// Each finished piece of speech, as text (dictation, notes):
//   await voice.start(onText, opts)  start listening; onText(text) gets each finished piece, in order
//                                    opts: language ("en", optional), onState(state, detail) with state one of
//                                    "listening", "speech", "off", "error" (detail: the message)
//   voice.stop()                     stop listening; the words still being heard come first
//   voice.mode()                     "stream" or "browser", known after start
// Live, word by word (what was said shows while it's said):
//   const session = await voice.listen({ language, keyterms, onEvent })   (null in a screenshot)
//     keyterms: words it should expect (names, jargon), e.g. ["Sentosa"]
//     onEvent(e), e one of:
//       {type: "state", state: "listening" | "speech" | "off"}   off: the end (after stop, or an error)
//       {type: "partial", seg, text}   the words so far of segment seg; later partials of seg replace them
//       {type: "final", seg, text}     seg's settled words (replaces its partials); finals come in order
//       {type: "turn_end"}             a pause: the finals since the last turn_end or drop are one thought
//       {type: "drop"}                 a pause where those finals were only filler (the server's gate): ignore them
//       {type: "level", level}         the mic's loudness, 0 to 1, 20 times a second (to show it's listening)
//       {type: "warning", source, message}   something doesn't work, but voice goes on (to show the user): source
//                                      "voice" (the server's speech to text failed: now the browser's recognition) or
//                                      "decision" (the decision model is off: every pause sends)
//       {type: "error", code, message} voice can't go on; code: auth, quota, network, audio or provider; off follows
//   session.stop()                    the last words still come, then state off
// One listens at a time: start or listen stops the one before.
// "stream" (the server has a speech-to-text provider: the voice extension's index.ts): the mic goes to
// /voice/listen as it's heard. "browser": the browser's own speech recognition (Chrome, Edge, Safari; audio goes to
// their vendor). When the server's provider fails (a refused key, say), at the start or part-way, listening carries
// on with the browser's, with a warning; only a browser without one (Firefox) stops.
const shot = new URLSearchParams(window.top.location.search).has("shot");  // a screenshot: don't listen
let mode = null, current = null;

async function listen({ language = "", keyterms = [], onEvent = () => {} } = {}) {
  current?.stop();
  if (shot) return null;
  const config = await fetch("/voice/config").then((r) => r.json()).catch(() => ({ mode: "browser" }));
  mode = config.mode;
  let mic;
  try { mic = await openMic(); }
  catch (e) { onEvent({ type: "error", code: "audio", message: "microphone: " + e.message }); onEvent({ type: "state", state: "off" }); return null; }
  for (const message of config.warnings ?? []) onEvent({ type: "warning", source: "decision", message });
  current = mode === "stream" ? stream(mic, language, keyterms, onEvent) : browser(mic, language, onEvent, config.fallback);
  return current;
}

async function start(onText, { language = "", onState = () => {} } = {}) {
  await listen({ language, onEvent: (e) => {
    if (e.type === "final") onText(e.text);
    else if (e.type === "state") onState(e.state);
    else if (e.type === "error") onState("error", e.message);
  } });
}

function stop() { current?.stop(); }

// ---------- the microphone: 16 kHz PCM frames and their loudness (mic.js) ----------
async function openMic() {
  const media = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const ctx = new AudioContext();
  await ctx.audioWorklet.addModule("/voice/mic.js");
  const node = new AudioWorkletNode(ctx, "mic");
  ctx.createMediaStreamSource(media).connect(node);
  node.connect(ctx.destination);  // silent: keeps the graph running
  let open = true;
  const mic = {
    onFrame: () => {},
    close() {
      if (!open) return;
      open = false;
      node.port.onmessage = null;
      media.getTracks().forEach((t) => t.stop());
      ctx.close();
    },
  };
  node.port.onmessage = (e) => mic.onFrame(e.data);
  return mic;
}

// ---------- stream: the server's provider, through /voice/listen ----------
function stream(mic, language, keyterms, onEvent) {
  const ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/voice/listen");
  ws.binaryType = "arraybuffer";
  const early = [];  // audio while it connects
  let off = false, heard = false, instead = null;  // heard: it was listening; instead: the browser's, once this failed
  const end = () => {
    if (off) return;
    off = true;
    mic.close();
    if (current === session) current = null;
    onEvent({ type: "state", state: "off" });
  };
  const fallBack = (why) => {  // the same mic and the same listener, on the browser's recognition from here on
    off = true;
    ws.onclose = ws.onmessage = null;
    ws.close();
    mode = "browser";
    instead = browser(mic, language, onEvent, why, heard);
    if (current === session) current = instead;
  };
  mic.onFrame = ({ pcm, level }) => {
    onEvent({ type: "level", level });
    if (ws.readyState === WebSocket.OPEN) ws.send(pcm); else if (ws.readyState === WebSocket.CONNECTING) early.push(pcm);
  };
  ws.onopen = () => {
    ws.send(JSON.stringify({ type: "start", language, keyterms }));
    for (const pcm of early.splice(0)) ws.send(pcm);
  };
  ws.onmessage = (e) => {
    const ev = JSON.parse(e.data);
    if (ev.type === "state" && ev.state === "listening") heard = true;
    if (ev.type === "error" && ev.reason) fallBack(ev.reason);
    else if (ev.type === "state" && ev.state === "off") end(); else onEvent(ev);
  };
  ws.onclose = (e) => { if (!off) fallBack(e.reason || "couldn't reach Chalky's voice service"); };
  const session = {
    stop() {
      if (instead) return instead.stop();
      mic.close();  // the server finishes what it heard, then says off
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "stop" })); else { ws.close(); end(); }
    },
  };
  return session;
}

// ---------- browser: its speech recognition, restarted when it ends by itself ----------
// Each of its final results comes at a pause, so each is also a turn_end. why: the server's provider is set up but
// failed (in words: "Deepgram didn't accept the API key"); midway: it failed after it had started listening.
function browser(mic, language, onEvent, why = "", midway = false) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    mic.close();
    onEvent({ type: "error", code: "provider", message: why
      ? `Voice ${midway ? "stopped" : "can't start"}: ${why}, and this browser has no speech recognition of its own. `
        + "Fix it in /voice, or use Chrome, Edge or Safari."
      : "This browser has no speech recognition of its own. Set up a voice service in /voice, or use Chrome, Edge or Safari." });
    onEvent({ type: "state", state: "off" });
    return null;
  }
  if (why) onEvent({ type: "warning", source: "voice",
    message: `${why[0].toUpperCase()}${why.slice(1)}, so voice is using your browser's speech recognition instead.` });
  const rec = new SR();
  let on = true, running = false, round = 0;  // round: it numbers results afresh after each restart
  rec.continuous = true;
  rec.interimResults = true;
  if (language) rec.lang = language;
  mic.onFrame = ({ level }) => onEvent({ type: "level", level });
  rec.onresult = (e) => {
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const text = e.results[i][0].transcript.trim(), seg = `${round}:${i}`;
      if (!text) continue;
      if (!e.results[i].isFinal) onEvent({ type: "partial", seg, text });
      else { onEvent({ type: "final", seg, text }); onEvent({ type: "turn_end" }); }
    }
  };
  rec.onspeechstart = () => onEvent({ type: "state", state: "speech" });
  rec.onerror = (e) => {
    if (e.error === "no-speech" || e.error === "aborted") return;
    onEvent(e.error === "not-allowed" ? { type: "error", code: "audio", message: "microphone: permission denied" }
      : { type: "error", code: e.error === "network" ? "network" : "provider", message: `The browser's speech recognition stopped (${e.error}).` });
    session.stop();
  };
  const end = () => {
    if (current === session) current = null;
    onEvent({ type: "state", state: "off" });
  };
  const run = () => { running = true; rec.start(); };
  rec.onend = () => {  // it stops by itself after silence or minutes
    running = false;
    if (on) { round++; setTimeout(() => on && run(), 300); } else end();
  };
  const session = {
    stop() {
      if (!on) return;
      on = false;
      mic.close();
      if (running) rec.stop(); else end();  // between a stop and its restart: nothing to wait for
    },
  };
  run();
  if (!midway) onEvent({ type: "state", state: "listening" });
  return session;
}

export default { start, stop, listen, mode: () => mode };
