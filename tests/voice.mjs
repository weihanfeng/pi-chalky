// Voice: the session's rules (agent/extensions/voice/session.ts) with a fake provider and a fake gate, then every
// provider whose settings are there, on real speech (macOS `say`; skipped without it), and every gate whose are.
//   node --env-file=.env tests/voice.mjs     (e.g. DEEPGRAM_API_KEY; STT_BASE_URL for openai-batch; CLOUDFLARE_*)
// Prints ok/FAIL per check.
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { session } from "../agent/extensions/voice/session.ts";
import { providers } from "../agent/extensions/voice/providers/index.ts";
import { WebSocketServer } from "ws";
import { gates, decide, reason } from "../agent/extensions/voice/gates/index.ts";

let failed = 0, passed = 0;
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || !detail ? "" : `: ${detail}`}`); ok ? passed++ : failed++; };
const section = (name) => console.log(`\n== ${name}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SECOND = 32000;  // bytes of audio a second
const audio = (seconds) => Buffer.alloc(Math.round(seconds * SECOND));

// a WebSocket as the session sees it: what it sent, whether it closed
function socket() {
  const sock = Object.assign(new EventEmitter(), { readyState: 1, sent: [], closed: false });
  sock.send = (text) => sock.sent.push(JSON.parse(text));
  sock.close = () => { sock.closed = true; sock.readyState = 3; };
  sock.say = (m) => sock.emit("message", Buffer.from(JSON.stringify(m)), false);
  sock.hear = (seconds) => { for (let i = 0; i < seconds * 20; i++) sock.emit("message", audio(0.05), true); };
  return sock;
}

// a provider that does what the test tells it: streams[i] is the i-th stream opened ({emit, got: bytes, finished})
function fake({ refuse } = {}) {
  const streams = [];
  return { streams, provider: { label: "Fakegram", model: "fake", partials: true, problem: () => null,
    async open(_options, emit) {
      await sleep(5);
      if (refuse) throw refuse;
      const s = { emit, got: 0, finished: false, aborted: false };
      streams.push(s);
      return { write: (pcm) => { s.got += pcm.length; }, finish: async () => { s.finished = true; s.onFinish?.(); }, abort: () => { s.aborted = true; } };
    } } };
}
const types = (sock) => sock.sent.map((e) => e.type === "state" ? e.state : e.type).join(" ");
const quiet = () => {};

section("session");
{
  const { streams, provider } = fake(), sock = socket();
  session(sock, provider, "fake", { log: quiet });
  sock.hear(0.5);  // before start: not sent anywhere
  sock.say({ type: "start", language: "en" });
  sock.hear(1);    // while the stream opens: kept for it
  await sleep(20);
  check(streams.length === 1 && streams[0].got === SECOND, "audio while the stream opens reaches it; audio before start doesn't", streams[0]?.got);
  const { emit } = streams[0];
  emit({ type: "partial", seg: "0.00", text: "let's" });
  emit({ type: "final", seg: "0.00", text: "Let's plan.", start: 0, end: 0.9 });
  emit({ type: "turn_end" });
  emit({ type: "turn_end" });
  streams[0].onFinish = () => emit({ type: "final", seg: "1.00", text: "Budget.", start: 1, end: 1.6 });
  sock.say({ type: "stop" });
  await sleep(20);
  check(types(sock) === "listening partial final turn_end final turn_end off", "events in order, turn_end once, and one after the last words", types(sock));
  check(sock.sent[1].seg === "1:0.00" && sock.sent[2].seg === "1:0.00", "segment ids carry the stream", sock.sent[1].seg);
  check(streams[0].finished && sock.closed, "stop finishes the stream, then closes");
}
{
  const { streams, provider } = fake(), sock = socket();
  session(sock, provider, "fake", { log: quiet });
  sock.say({ type: "start" });
  await sleep(20);
  sock.hear(5);
  streams[0].emit({ type: "final", seg: "0.00", text: "one two", start: 0, end: 4.0 });
  streams[0].emit({ type: "error", code: "network", message: "dropped", retry: true });
  sock.hear(0.5);  // said while it reconnects
  await sleep(20);
  check(streams.length === 2 && streams[0].aborted, "a dropped stream is replaced");
  const got = streams[1]?.got / SECOND, base = 5.5 - got;  // where the new stream starts in the session
  check(got >= 3.5 && got < 3.6, "the new stream gets the 3 s before the drop again (whole frames), then what came since", got);
  streams[1].emit({ type: "final", seg: "a", text: "two", start: 0, end: 4.0 - base });                 // up to 4.0: heard already
  streams[1].emit({ type: "final", seg: "b", text: "three", start: 4.0 - base, end: 4.9 - base });   // 4.0 to 4.9: new
  const finals = sock.sent.filter((e) => e.type === "final");
  check(finals.length === 2 && finals[1].text === "three" && Math.abs(finals[1].start - 4.0) < 1e-9 && finals[1].seg === "2:b",
    "the replay's repeat is dropped; the new words keep session times", JSON.stringify(finals.at(-1)));
  check(!sock.sent.some((e) => e.type === "error"), "a retried drop isn't reported");
}
{
  const { streams, provider } = fake(), sock = socket();
  session(sock, provider, "fake", { log: quiet });
  sock.say({ type: "start" });
  await sleep(20);
  for (let i = 0; i < 4; i++) { streams.at(-1).emit({ type: "error", code: "network", message: "dropped", retry: true }); await sleep(20); }
  check(streams.length === 4 && types(sock) === "listening error off" && sock.closed, "after 3 retries the error is sent, then off", types(sock));
}
{
  const { provider } = fake({ refuse: { type: "error", code: "auth", message: "deepgram: 401", retry: false } }), sock = socket();
  const reports = [];
  session(sock, provider, "fake", { log: quiet, report: (...r) => reports.push(r) });
  sock.say({ type: "start" });
  await sleep(20);
  check(types(sock) === "error off" && sock.sent[0].code === "auth" && sock.closed, "a refused key: auth error, off", types(sock));
  check(sock.sent[0].reason === "Fakegram didn't accept the API key", "the error says what it means, in words", sock.sent[0].reason);
  check(reports[0]?.[0] === "voice" && reports[0][2] === true, "a refused key is reported, to remember", JSON.stringify(reports));
}

section("session with a gate");
{
  // the gate answers from a script: what it was asked, and when each answer comes
  const asked = [], answers = { "Budget's about": "wait", "Budget's about twelve thousand.": "send", "um okay": "drop", "slow": "late", "broken": "fail" };
  const judge = async (said, lastSent) => {
    asked.push([said, lastSent]);
    const a = answers[said] ?? "send";
    if (a === "fail") throw new Error("gate down");
    if (a === "late") await sleep(30);
    return a === "late" ? "drop" : a;
  };
  const { streams, provider } = fake(), sock = socket();
  session(sock, provider, "fake", { judge, log: quiet });
  sock.say({ type: "start" });
  await sleep(20);
  const say = async (text, t) => { streams[0].emit({ type: "final", seg: String(t), text, start: t, end: t + 0.5 }); streams[0].emit({ type: "turn_end" }); await sleep(5); };
  await say("Budget's about", 0);
  check(types(sock) === "listening final", "wait: nothing sent", types(sock));
  await say("twelve thousand.", 1);
  check(types(sock) === "listening final final turn_end", "the next pause asks again with all of it, and sends", types(sock));
  check(asked[1][0] === "Budget's about twelve thousand.", "the gate sees the words since the last send", asked[1]?.[0]);
  await say("um okay", 2);
  check(sock.sent.at(-1).type === "drop" && asked[2][1] === "Budget's about twelve thousand.", "drop; with the last sent message as context", types(sock));
  await say("broken", 3);
  check(sock.sent.at(-1).type === "turn_end", "a failing gate: sent anyway");
  streams[0].emit({ type: "final", seg: "4", text: "slow", start: 4, end: 4.5 }); streams[0].emit({ type: "turn_end" });
  streams[0].emit({ type: "final", seg: "5", text: "and more", start: 5, end: 5.5 });  // spoken before the answer came
  await sleep(50);
  check(sock.sent.at(-1).type === "final", "an answer about fewer words than were said since is ignored", types(sock));
  streams[0].emit({ type: "turn_end" });
  await sleep(10);
  check(sock.sent.at(-1).type === "turn_end" && asked.at(-1)[0] === "slow and more", "the next pause asks about all of it", asked.at(-1)?.[0]);
  await say("Budget's about", 6);
  sock.say({ type: "stop" });
  await sleep(20);
  check(types(sock).endsWith("final turn_end off"), "stop sends what the gate held", types(sock).split(" ").slice(-3).join(" "));
}
{
  const { streams, provider } = fake(), sock = socket();
  session(sock, provider, "fake", { judge: async () => "wait", log: quiet });
  sock.say({ type: "start" });
  await sleep(20);
  streams[0].emit({ type: "final", seg: "0", text: "so the", start: 0, end: 0.5 }); streams[0].emit({ type: "turn_end" });
  await sleep(4000);
  streams[0].emit({ type: "partial", seg: "1", text: "budget" });  // talking again: the next pause decides
  await sleep(1500);
  check(sock.sent.at(-1).type === "partial", "speech after a wait cancels the 5 s send", types(sock));
  streams[0].emit({ type: "final", seg: "1", text: "budget is", start: 1, end: 1.5 }); streams[0].emit({ type: "turn_end" });
  await sleep(5200);
  check(sock.sent.at(-1).type === "turn_end", "5 s of quiet after a wait: sent anyway", types(sock));
}
{
  // a refused key: one warning, and the gate isn't asked again this session
  const { streams, provider } = fake(), sock = socket(), reports = [];
  let calls = 0;
  const judge = async () => { calls++; throw Object.assign(new Error("clef-flash: 401"), { code: "auth", reason: "Cloudflare didn't accept the account ID or API token" }); };
  session(sock, provider, "fake", { judge, log: quiet, report: (...r) => reports.push(r) });
  sock.say({ type: "start" });
  await sleep(20);
  for (let i = 0; i < 3; i++) { streams[0].emit({ type: "final", seg: String(i), text: `words ${i}`, start: i, end: i + 0.5 }); streams[0].emit({ type: "turn_end" }); await sleep(5); }
  const warnings = sock.sent.filter((e) => e.type === "warning");
  check(calls === 1 && warnings.length === 1 && warnings[0].source === "decision", "a refused gate key: one warning, not asked again", `${calls} calls, ${warnings.length} warnings`);
  check(warnings[0]?.message === "The decision model is off: Cloudflare didn't accept the account ID or API token. Voice still works and sends what you say at every pause.",
    "the warning says what happened and that voice goes on", warnings[0]?.message);
  check(sock.sent.filter((e) => e.type === "turn_end").length === 3, "every pause still sends");
  check(reports.length === 1 && reports[0][0] === "decision" && reports[0][2] === true, "reported, to remember", JSON.stringify(reports));
}
{
  // late answers: a one-off just sends; three in a row turn it off for the session (not remembered)
  const { streams, provider } = fake(), sock = socket(), reports = [];
  let calls = 0;
  const judge = async () => { calls++; throw Object.assign(new Error("no answer within 1000 ms"), { code: "late", reason: "it's answering too slowly right now" }); };
  session(sock, provider, "fake", { judge, log: quiet, report: (...r) => reports.push(r) });
  sock.say({ type: "start" });
  await sleep(20);
  const pause = async (i) => { streams[0].emit({ type: "final", seg: String(i), text: `w${i}`, start: i, end: i + 0.5 }); streams[0].emit({ type: "turn_end" }); await sleep(5); };
  await pause(0);
  check(!sock.sent.some((e) => e.type === "warning") && sock.sent.at(-1).type === "turn_end", "one late answer: sent, no warning");
  await pause(1); await pause(2); await pause(3);
  const warnings = sock.sent.filter((e) => e.type === "warning");
  check(calls === 3 && warnings.length === 1 && /too slow/.test(warnings[0].message) && reports[0]?.[2] === false,
    "three late in a row: off for the session, with a warning, not remembered", `${calls} calls; ${warnings[0]?.message}`);
}

section("through a proxy such as LiteLLM (a fake one)");
{
  // the fake: POST /v1/systemone answers by the key; WS /v1/listen and /own/listen say what they were sent
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let body = ""; for await (const c of req) body += c;
    seen.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(body || "{}") });
    const reply = (status, data) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
    const auth = req.headers.authorization;
    if (auth === "Bearer spent") return reply(422, { error: { message: "Budget has been exceeded!", type: "budget_exceeded", code: "400" } });
    if (auth !== "Bearer owner") return reply(401, { error: { message: "Authentication Error" } });
    reply(200, { answers: { ready: { choice: "drop", confidence: 0.9, probabilities: { send: 0.05, wait: 0.05, drop: 0.9 } } } });
  });
  const wss = new WebSocketServer({ server });
  wss.on("connection", (ws, req) => {
    seen.push({ path: req.url.split("?")[0], auth: req.headers.authorization, model: new URL(req.url, "http://x").searchParams.get("model") });
    ws.on("message", (raw, binary) => { if (!binary && JSON.parse(String(raw)).type === "CloseStream") ws.close(1000); });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const env = { VOICE_GATE_BASE_URL: `${base}/v1/`, VOICE_GATE_MODEL: "voice-gate-clef", VOICE_GATE_API_KEY: "owner",
    STT_BASE_URL: `${base.replace("http", "ws")}/v1`, STT_API_KEY: "owner" };
  const NAMES = [...Object.keys(env), "DEEPGRAM_API_KEY", "DEEPGRAM_BASE_URL"];
  const before = Object.fromEntries(NAMES.map((n) => [n, process.env[n]]));  // a real run's, for the sections after
  for (const n of NAMES) delete process.env[n];
  Object.assign(process.env, env);

  const gate = gates.systemone;
  check(!gate.problem() && await decide(gate, "um, okay", "") === "drop", "systemone: asks the endpoint, reads its answer");
  check(seen[0].path === "/v1/systemone" && seen[0].auth === "Bearer owner" && seen[0].body.model === "voice-gate-clef"
    && seen[0].body.questions.ready.type === "choice", "the route and key, and the same question as the other gates", JSON.stringify(seen[0]));
  const failure = async () => { try { await decide(gate, "x", ""); } catch (e) { return e; } };
  process.env.VOICE_GATE_API_KEY = "spent";
  const spent = await failure();
  check(spent?.code === "quota" && reason(gate, spent) === "the decision model's endpoint says the account is over its limit or out of credit",
    "a spent budget (422 budget_exceeded): out of credit", `${spent?.code}: ${spent && reason(gate, spent)}`);
  process.env.VOICE_GATE_API_KEY = "wrong";
  check((await failure())?.code === "auth", "a refused key: auth");
  delete process.env.VOICE_GATE_MODEL;
  check(!!gate.problem(), "no model: not configured", gate.problem());

  const listen = async () => {
    seen.length = 0;
    const stream = await providers.deepgram.open({ model: "nova-3" }, () => {});
    await stream.finish();
    return seen[0];
  };
  const viaProxy = await listen();
  check(viaProxy?.path === "/v1/listen" && viaProxy.auth === "Bearer owner" && viaProxy.model === "nova-3",
    "deepgram without its own key: STT_BASE_URL, with the key as Bearer", JSON.stringify(viaProxy));
  process.env.DEEPGRAM_API_KEY = "dg"; process.env.DEEPGRAM_BASE_URL = `${base.replace("http", "ws")}/own`;
  const own = await listen();
  check(own?.path === "/own/listen" && own.auth === "Token dg", "with DEEPGRAM_API_KEY: Deepgram's own settings, never the proxy's", JSON.stringify(own));
  delete process.env.DEEPGRAM_API_KEY; delete process.env.DEEPGRAM_BASE_URL; delete process.env.STT_BASE_URL; delete process.env.STT_API_KEY;
  check(providers.deepgram.problem() === "Deepgram needs an API key", "neither: needs a key");

  for (const n of NAMES) if (before[n] === undefined) delete process.env[n]; else process.env[n] = before[n];
  wss.close(); server.close();
}

section("the model list leaves out routes that aren't for chat");
{
  const { forChat } = await import("../agent/extensions/model/routes.ts");
  const list = [{ id: "gpt" }, { id: "luna", mode: "chat" }, { id: "nova-3", mode: "audio_transcription" },
    { id: "voice-gate-clef", mode: "evaluation" }, { id: "o-pro", mode: "responses" }];
  const kept = list.filter(forChat).map((m) => m.id).join(" ");
  check(kept === "gpt luna o-pro", "chat, responses and unsaid kept; speech to text and the decision model left out", kept);
}

// ---- real gates: phrases whose verdict isn't in doubt ----
for (const [name, gate] of Object.entries(gates)) {
  section(`gate ${name}`);
  if (gate.problem()) { console.log(`skipped: ${gate.problem()}`); continue; }
  for (const [said, want] of [["Budget's about", "wait"], ["Add a card for the budget: twelve thousand dollars.", "send"],
    ["um, okay", "drop"], ["And for venue, maybe Sentosa or", "wait"]]) {
    const t = performance.now();
    try {
      const got = await decide(gate, said, "Let's plan the team offsite.");
      check(got === want, `"${said}" -> ${want} (${Math.round(performance.now() - t)} ms)`, got);
    } catch (e) { check(false, `"${said}" -> ${want}`, e.message); }
  }
}

// ---- real providers: the same speech through each, checked against the rules in providers/types.ts ----
const TEXT = "Let's plan the team offsite. We need to sort out venue, budget and the agenda. [[slnc 1500]] "
  + "Budget's about twelve thousand. And for venue, maybe Sentosa or somewhere east.";
let pcm = null;
try {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "chalky-voice-")), "speech.wav");
  execFileSync("say", ["-o", file, "--data-format=LEI16@16000", TEXT]);
  pcm = fs.readFileSync(file).subarray(44);  // after the WAV header
  fs.rmSync(path.dirname(file), { recursive: true });
} catch { console.log("\n(no `say`: real providers skipped)"); }

for (const [name, provider] of Object.entries(providers)) {
  if (!pcm) break;
  section(`provider ${name}`);
  if (provider.problem()) { console.log(`skipped: ${provider.problem()}`); continue; }
  const events = [];
  let stream;
  try { stream = await provider.open({ model: process.env.STT_PROVIDER === name && process.env.STT_MODEL || provider.model, keyterms: ["Sentosa"] }, (e) => events.push(e)); }
  catch (e) { check(false, "opens", e.message ?? e); continue; }
  for (let i = 0; i < pcm.length; i += 1600) { stream.write(pcm.subarray(i, i + 1600)); await sleep(50); }  // 50 ms frames, as a mic sends them
  for (let i = 0; i < 40; i++) stream.write(Buffer.alloc(1600));  // 2 s of quiet
  await stream.finish();
  const finals = events.filter((e) => e.type === "final"), text = finals.map((e) => e.text).join(" ");
  const errors = events.filter((e) => e.type === "error");
  check(!errors.length, "no errors", JSON.stringify(errors[0]));
  check(/budget/i.test(text) && /12,000|twelve thousand/i.test(text) && /sentosa/i.test(text), "hears the words (and the key term)", text);
  check(finals.every((f, i) => typeof f.seg === "string" && f.end > f.start && (i === 0 || f.start >= finals[i - 1].end - 0.01)),
    "finals in order, not overlapping", finals.map((f) => `${f.start.toFixed(2)}-${f.end.toFixed(2)}`).join(" "));
  const firstFinal = events.findIndex((e) => e.type === "final");
  check(!provider.partials || events.slice(0, firstFinal).some((e) => e.type === "partial"), `partials before finals (it says partials: ${provider.partials})`);
  const turn = events.findIndex((e) => e.type === "turn_end");
  check(turn > 0 && turn < events.findLastIndex((e) => e.type === "final"), "a turn_end at the pause, before the last words",
    events.map((e) => e.type[0]).join(""));
  check(events.every((e) => ["state", "partial", "final", "turn_end", "error"].includes(e.type)), "only the shared events");
}

section("settings: /voice's, else the environment");
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chalky-voice-settings-"));
  globalThis.chalky = { data: dir, shared: new Map() };  // as the host: where it saves
  const { setting, source, save, problems } = await import("../agent/extensions/voice/settings.ts");
  process.env.STT_MODEL = "from-env";
  check(setting("STT_MODEL") === "from-env" && source("STT_MODEL") === "env", "nothing saved: the environment's");
  problems().set("voice", { text: "x", at: 0, remember: true });
  save({ STT_MODEL: "saved-one", DEEPGRAM_API_KEY: "k" });
  check(setting("STT_MODEL") === "saved-one" && source("STT_MODEL") === "saved", "saved wins over the environment");
  check((fs.statSync(path.join(dir, "voice.json")).mode & 0o777) === 0o600, "saved readable by this user only");
  check(problems().size === 0, "a save forgets the problems seen (worth trying again)");
  save({ STT_MODEL: null });
  check(setting("STT_MODEL") === "from-env" && setting("DEEPGRAM_API_KEY") === "k", "null forgets the saved one: back to the environment's");
  let refused = false;
  try { save({ PATH: "/bin" }); } catch { refused = true; }
  check(refused, "only voice settings can be saved");
  delete process.env.STT_MODEL; delete globalThis.chalky;
  fs.rmSync(dir, { recursive: true });
}

console.log(`\n${passed} ok, ${failed} failed`);
process.exit(failed ? 1 : 0);
