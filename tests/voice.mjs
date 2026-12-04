// Voice: the session's rules (agent/extensions/voice/session.ts) with a fake provider and a fake gate, then every
// provider whose settings are there, on real speech (macOS `say`; skipped without it), and the gate on every decision
// model whose are; then the voice and decision model settings.
//   node --env-file=.env tests/voice.mjs     (e.g. DEEPGRAM_API_KEY; STT_BASE_URL for openai-batch; CLOUDFLARE_*)
// Prints ok/FAIL per check.
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { session } from "../agent/extensions/voice/session.ts";
import { providers } from "../agent/extensions/voice/providers/index.ts";
import { judge } from "../agent/extensions/voice/gate.ts";
import { models, ask } from "../agent/extensions/decision/models/index.ts";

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
  check(reports[0]?.[0] === "Fakegram didn't accept the API key" && reports[0][1] === true, "a refused key is reported, to remember", JSON.stringify(reports));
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
  check(!reports.length, "not reported by voice: the decision extension remembers a refused key", JSON.stringify(reports));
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
  check(calls === 3 && warnings.length === 1 && /too slow/.test(warnings[0].message) && !reports.length,
    "three late in a row: off for the session, with a warning, not remembered", `${calls} calls; ${warnings[0]?.message}`);
}

// ---- real decision models, as voice's gate: phrases whose verdict isn't in doubt ----
for (const [name, model] of Object.entries(models)) {
  section(`gate on ${name}`);
  if (model.problem()) { console.log(`skipped: ${model.problem()}`); continue; }
  const decide = judge((body, ms) => ask(model, body, ms));
  for (const [said, want] of [["Budget's about", "wait"], ["Add a card for the budget: twelve thousand dollars.", "send"],
    ["um, okay", "drop"], ["And for venue, maybe Sentosa or", "wait"]]) {
    const t = performance.now();
    try {
      const got = await decide(said, "Let's plan the team offsite.");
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

section("decision model: its settings, and a refused key remembered");
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chalky-decision-settings-"));
  globalThis.chalky = { data: dir, shared: new Map() };
  const { setting, source, save, problems } = await import("../agent/extensions/decision/settings.ts");
  const { current } = await import("../agent/extensions/decision/models/index.ts");
  const { fail } = await import("../agent/extensions/decision/models/types.ts");
  const env = { ...process.env };
  for (const n of ["DECISION_MODEL", "VOICE_GATE", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", "TYPESAFE_API_KEY"]) delete process.env[n];

  // what /voice saved of it before (v0.3.0) moves to decision.json, the first time it's read
  fs.writeFileSync(path.join(dir, "voice.json"), JSON.stringify({ STT_PROVIDER: "deepgram", VOICE_GATE: "clef-flash", CLOUDFLARE_API_TOKEN: "t" }));
  check(setting("DECISION_MODEL") === "clef-flash" && setting("CLOUDFLARE_API_TOKEN") === "t", "voice.json's VOICE_GATE and key move over");
  const voice = JSON.parse(fs.readFileSync(path.join(dir, "voice.json"), "utf8"));
  check(JSON.stringify(voice) === '{"STT_PROVIDER":"deepgram"}', "and leave voice.json, which keeps its own", JSON.stringify(voice));
  check((fs.statSync(path.join(dir, "decision.json")).mode & 0o777) === 0o600, "saved readable by this user only");

  save({ DECISION_MODEL: null });
  process.env.VOICE_GATE = "jev";
  check(setting("DECISION_MODEL") === "jev" && source("DECISION_MODEL") === "env", "VOICE_GATE in the environment still names it");
  process.env.DECISION_MODEL = "clef";
  check(setting("DECISION_MODEL") === "clef", "DECISION_MODEL wins over VOICE_GATE");
  let refused = false;
  try { save({ STT_PROVIDER: "x" }); } catch { refused = true; }
  check(refused, "only decision model settings can be saved");

  // a refused key: remembered, so current() is off (with why) until a save
  save({ DECISION_MODEL: "clef-flash", CLOUDFLARE_ACCOUNT_ID: "a" });
  check(current().model === models["clef-flash"], "set up: in use");
  const refusing = { label: "Cloudflare", problem: () => null, ask: async () => { throw fail("auth", "clef-flash: 401"); } };
  const error = await ask(refusing, {}, 1000).catch((e) => e);
  check(error.code === "auth" && error.reason === "Cloudflare didn't accept the account ID or API token", "a refusal throws, with its reason in words", error.reason);
  check(!current().model && current().problem === error.reason, "and is remembered: off, saying why", JSON.stringify(current()));
  save({});
  check(current().model === models["clef-flash"] && !problems().size, "a save tries it again");
  const slow = { label: "Slow", problem: () => null, ask: (_body, signal) => new Promise((_r, no) => {
    const busy = setTimeout(() => {}, 5000);  // as a request in flight would, keeps Node running until the time limit
    signal.addEventListener("abort", () => { clearTimeout(busy); no(signal.reason); });
  }) };
  const late = await ask(slow, {}, 50).catch((e) => e);
  check(late.code === "late" && current().model, "past the time limit: late, not remembered", late.message);

  for (const n of Object.keys(process.env)) if (!(n in env)) delete process.env[n];
  Object.assign(process.env, env);
  delete globalThis.chalky;
  fs.rmSync(dir, { recursive: true });
}

console.log(`\n${passed} ok, ${failed} failed`);
process.exit(failed ? 1 : 0);
