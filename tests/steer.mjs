// The user's messages to a busy agent (team/index.ts): steered into its turn when the turn is for the user, ending a
// team_ask wait, waiting in the inbox when the turn is for another agent, dropped by Stop; the page's "queued" events.
//   node tests/steer.mjs   (PORT: default 3310; SHOTS=<folder>: keep the page's screenshots there)
// A fresh home in the system's temp folder, its own server, and a scripted model (an OpenAI-compatible endpoint here,
// so the steps' timing is known): what it answers depends on the message that started the turn and the tool results
// since. Prints ok/FAIL per check.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import WebSocket from "ws";

const ROOT = path.resolve(import.meta.dirname, ".."), PORT = Number(process.env.PORT || 3310);
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "chalky-steer-"));
const CHECK = path.join(ROOT, "agent/skills/browser-check/scripts/check.mjs"), SHOTS = process.env.SHOTS || HOME;
const DURING = "(sent while you were working";
let failed = 0, passed = 0;
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || !detail ? "" : `: ${detail}`}`); ok ? passed++ : failed++; };
const section = (name) => console.log(`\n== ${name}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const said = (m) => typeof m.content === "string" ? m.content : (m.content ?? []).map((p) => p.text ?? "").join("");

// ---- the model: the turn's first message picks the script ----
function script(messages) {
  const starts = messages.flatMap((m, i) => m.role === "user" && !said(m).includes(DURING) ? [i] : []);
  const i = starts.at(-1), first = said(messages[i]), tools = messages.slice(i + 1).filter((m) => m.role === "tool").length;
  if (first.includes("[reply from")) return { text: "got the reply" };
  if (first.includes("HELP")) return tools ? { text: "helped" } : { tool: "bash", args: { command: "sleep 4" } };
  if (first.includes("ASK")) return [{ tool: "team_spawn", args: { role: "helper" } },
    { tool: "team_ask", args: { to: "agent2", text: "HELP please" } }][tools] ?? { text: "carried on" };
  if (first.includes("SLOW")) return tools ? { text: "done" } : { tool: "bash", args: { command: "sleep 3" } };
  return { text: "ok" };
}
const requests = [];  // each model call's messages
const model = http.createServer((req, res) => {
  if (req.url.endsWith("/models")) return res.end(JSON.stringify({ data: [{ id: "fake" }] }));
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const { messages } = JSON.parse(body), reply = script(messages);
    requests.push(messages);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk",
      created: 0, model: "fake", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    if (reply.tool) chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call${requests.length}`, type: "function",
      function: { name: reply.tool, arguments: JSON.stringify(reply.args) } }] });
    else chunk({ role: "assistant", content: reply.text });
    chunk({}, reply.tool ? "tool_calls" : "stop");
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));

// ---- the server, and a WebSocket like the page's ----
const server = spawn(process.execPath, [path.join(ROOT, "server.ts")], { env: { ...process.env, CHALKY_HOME: HOME,
  PORT: String(PORT), MODEL_BASE_URL: `http://127.0.0.1:${model.address().port}/v1`, MODEL_API_KEY: "test", MODEL_NAME: "fake" },
  stdio: ["ignore", "pipe", "pipe"] });
let log = "";
server.stdout.on("data", (d) => (log += d)); server.stderr.on("data", (d) => (log += d));
for (let i = 0; i < 60 && !log.includes("chalky (pi) on"); i++) await sleep(500);
const events = [];
const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
ws.on("message", (raw) => events.push(JSON.parse(raw)));
await new Promise((r) => ws.on("open", r));
const send = (m) => ws.send(JSON.stringify(m));
async function waitFor(pred, ms = 15000, from = 0) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const e = events.slice(from).find(pred); if (e) return e; }
  return null;
}
// an agent's status saying it runs this tool; then every agent idle, from a point when one was busy
const doing = (agent, what, from) => waitFor((e) => e.type === "status" && e.agents[agent]?.doing?.startsWith(what), 15000, from);
const idle = (busy) => waitFor((e) => e.type === "status" && Object.values(e.agents).every((a) => a.state === "idle"), 30000,
  events.indexOf(busy));
const messages = (from, pred) => events.slice(from).filter((e) => e.type === "message" && pred(e));

try {
  section("a message to an agent busy on your turn goes into that turn");
  let mark = events.length;
  send({ to: "agent1", text: "SLOW: make a chart" });
  let busy = await doing("agent1", "bash", mark);
  check(!!busy, "agent1 is running its slow step");
  send({ to: "agent1", text: "make it blue" });
  send({ type: "voice", to: "agent1", text: "and totals on top" });
  const q = await waitFor((e) => e.type === "queued" && e.agent === "agent1" && e.steering.length === 2, 5000, mark);
  check(q?.steering.every((t) => t.includes(DURING)), "both wait in pi's queue, marked as sent while it worked (the grey label)");
  check(/ · spoken\]/.test(q?.steering[1]) && !/ · spoken\]/.test(q?.steering[0]), "the spoken one is marked as spoken");
  check(!!(await idle(busy)), "agent1 finishes");
  const after = requests.find((ms) => ms.some((m) => said(m).includes("make it blue")));
  const roles = after?.slice(-3).map((m) => m.role + (m.role === "user" ? `:${said(m).includes(DURING)}` : "")).join(" ");
  check(roles === "tool user:true user:true", "the next model call has both, after the step's result, in one go (steeringMode all)", roles);
  check(events.slice(mark).filter((e) => e.type === "run_start").length === 1, "one turn, not one per message");
  check(events.slice(mark).some((e) => e.type === "queued" && e.agent === "agent1" && !e.steering.length), "the queue empties (the label turns blue)");
  check(messages(mark, (e) => e.role === "user" && e.content.includes(DURING)).length === 2, "the record shows both as added");
  check(messages(mark, (e) => e.role === "assistant").at(-1)?.content === "done", "its one answer comes at the end");

  section("an agent waiting on a helper stops waiting; the helper's turn isn't yours");
  mark = events.length;
  send({ to: "agent1", text: "ASK a helper" });
  busy = await doing("agent2", "bash", mark);
  check(!!busy, "agent1 asked agent2, which is working on it");
  const sent = events.length;
  send({ to: "agent1", text: "never mind the helper" });
  send({ to: "agent2", text: "WAITS for its own turn" });
  const cut = await waitFor((e) => e.type === "message" && e.agent === "agent1" && e.role === "tool" && e.content.includes("You stopped waiting"), 3000, sent);
  check(!!cut, "agent1's team_ask returns at once");
  check(!events.slice(sent).some((e) => e.type === "queued" && e.agent === "agent2" && e.steering.some((t) => t.includes("WAITS"))),
    "the message to agent2 isn't steered into its turn for agent1");
  check(!!(await waitFor((e) => e.type === "status" && e.agents.agent2?.queued === 1, 3000, sent)), "it waits in agent2's inbox");
  check(!!(await idle(busy)), "both finish");
  const a1 = messages(mark, (e) => e.agent === "agent1");
  check(a1.some((e) => e.role === "user" && e.content.includes("never mind the helper") && e.content.includes(DURING)), "agent1 read your message in its turn");
  check(a1.some((e) => e.role === "assistant" && e.content === "got the reply"), "agent2's answer still reached agent1, as a reply");
  check(messages(mark, (e) => e.agent === "agent2" && e.role === "user" && e.content.includes("WAITS") && !e.content.includes(DURING)).length === 1,
    "agent2 took your message as a turn of its own");

  section("Stop: no new turn for what was sent before it");
  mark = events.length;
  send({ to: "agent1", text: "SLOW: another chart" });
  busy = await doing("agent1", "bash", mark);
  check(!!busy, "agent1 is running its slow step");
  send({ to: "agent1", text: "words before stop" });
  await waitFor((e) => e.type === "queued" && e.agent === "agent1" && e.steering.length === 1, 3000, mark);
  send({ type: "stop" });
  check(!!(await idle(busy)), "agent1 stops");
  const stopped = events.length;
  await sleep(3000);
  check(!events.slice(stopped).some((e) => e.type === "run_start"), "no turn starts afterwards");
  check(events.slice(mark).filter((e) => e.type === "queued" && e.agent === "agent1").at(-1)?.steering.length === 0, "the page's grey label goes");

  section("the page's labels");
  const label = "eval:[...document.querySelectorAll('.via')].map((l) => l.className + ': ' + l.textContent + ' / ' + l.previousElementSibling.textContent.trim())";
  let out = "";
  try {
    out = (await promisify(execFile)(process.execPath, [CHECK, `http://127.0.0.1:${PORT}/`, "wait:1500",
      "eval:document.body.dataset.panel='messages'", "type:#text=SLOW: a third chart", "key:Enter", "wait:1000",
      "type:#text=make it red", "key:Enter", "wait:600", label, `shot:${SHOTS}/steer-waiting.png`, "wait:4000", label,
      `shot:${SHOTS}/steer-added.png`, "eval:[...document.querySelectorAll('.text .mic')].map((m) => m.parentElement.textContent.trim())"], { encoding: "utf8", timeout: 120000 })).stdout;
  } catch (e) { out = (e.stdout ?? "") + (e.stderr ?? ""); }
  const [, waiting, added, mics] = [...out.matchAll(/^eval .* -> (.*)$/gm)].map((m) => JSON.parse(m[1]));
  check(waiting?.at(-1) === "via wait: agent1 reads this after its current step / → agent1make it red", "while it works: the grey label", JSON.stringify(waiting));
  check(added?.at(-1) === "via added: added to agent1's current work / → agent1make it red", "once read: the blue one", JSON.stringify(added));
  check(added?.some((l) => l.endsWith("make it blue")), "earlier ones show it too, from the record", JSON.stringify(added));
  check(JSON.stringify(mics) === JSON.stringify(["→ agent1and totals on top"]), "only the spoken message has a mic", JSON.stringify(mics));
  check(/errors \(0\)/.test(out), "no errors on the page", out.slice(-800));
} catch (e) {
  check(false, "the test ran", e.stack);
} finally {
  ws.close();
  server.kill();
  model.close();
  fs.rmSync(HOME, { recursive: true, force: true });
  if (failed) console.log(`\nserver log:\n${log.slice(-3000)}`);
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
