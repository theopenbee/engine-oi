import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { modelFromArgs, oiDiff, runArgs } from "../dist/oi.js";

const here = dirname(fileURLToPath(import.meta.url));
const entry = join(dirname(here), "dist", "index.js");
const root = realpathSync(mkdtempSync(join(tmpdir(), "engine-oi-run-")));
after(() => rmSync(root, { recursive: true, force: true }));
const posix = process.platform !== "win32";
const SESSION = "4d0ce91b-0856-44e2-b0d7-7765d824bba3";

test("runArgs", () => {
  assert.deepEqual(runArgs([]), ["rpc", "--yolo"]);
  assert.deepEqual(runArgs(["--effort", "high"]), ["rpc", "--yolo", "--effort", "high"]);
});

test("modelFromArgs", () => {
  assert.equal(modelFromArgs([]), undefined);
  assert.equal(modelFromArgs(["--effort", "high"]), undefined);
  assert.equal(modelFromArgs(["-m", "a/b"]), "a/b");
  assert.equal(modelFromArgs(["--model", "a/b"]), "a/b");
  assert.equal(modelFromArgs(["--model=a/b"]), "a/b");
  assert.equal(modelFromArgs(["-m", "a/b", "--model=c/d"]), "c/d");
  assert.equal(modelFromArgs(["-m"]), undefined);
});

test("oiDiff", () => {
  assert.equal(oiDiff("edit", { path: "a.txt", old_string: "one\ntwo", new_string: "one\n2\n" }), "-one\n-two\n+one\n+2");
  assert.equal(oiDiff("write", { path: "b.txt", content: "x\ny\n" }), "+x\n+y");
  assert.equal(oiDiff("write", { path: "b.txt", content: "" }), undefined);
  assert.equal(oiDiff("bash", { command: "ls" }), undefined);
  assert.equal(oiDiff("edit", "nonsense"), undefined);
});

function call(request, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", () => {
      const line = out.trim().split("\n").pop();
      try {
        resolve({ response: JSON.parse(line), stderr: err });
      } catch {
        reject(new Error(`no response: ${out} ${err}`));
      }
    });
    child.stdin.end(JSON.stringify(request) + "\n");
  });
}

function setup(name, scenario) {
  const dir = join(root, name);
  mkdirSync(join(dir, "work"), { recursive: true });
  const fake = join(dir, "oi");
  writeFileSync(fake, `#!/bin/sh\nexec "${process.execPath}" "${join(here, "fixtures", "acp-agent.mjs")}" "$@"\n`);
  chmodSync(fake, 0o755);
  writeFileSync(join(dir, "scenario.json"), JSON.stringify(scenario));
  const env = { ACP_SCENARIO: join(dir, "scenario.json"), ACP_RECORD: join(dir, "record.jsonl"), ACP_ARGV: join(dir, "argv.jsonl") };
  const request = (method, params) => ({
    protocol_version: 1,
    method,
    openbee_version: "test",
    engine_id: "oi",
    language: "en",
    config: { path: fake },
    data_dir: join(dir, "data"),
    state_dir: join(dir, "state"),
    params,
  });
  const lines = (file) => readFileSync(join(dir, file), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { dir, env, request, lines };
}

const turn = [
  { update: { sessionUpdate: "state_update", state: "running" } },
  { update: { sessionUpdate: "tool_call_update", toolCallId: "t1", name: "edit", title: "edit a.txt", kind: "edit", status: "in_progress", rawInput: { path: "a.txt", old_string: "x", new_string: "y" } } },
  { update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", content: [{ type: "content", content: { type: "text", text: "edited" } }] } },
  { update: { sessionUpdate: "agent_message_chunk", messageId: "a1", content: { type: "text", text: "hi there" } } },
  { update: { sessionUpdate: "state_update", state: "idle", stopReason: "end_turn", background: [] } },
];

test("run drives oi rpc and keeps the session", { skip: !posix }, async () => {
  const { dir, env, request, lines } = setup("run", { newSession: "s_oi_1", models: ["a/b", "c/d"], turn });
  const logPath = join(dir, "logs", "exec.log");
  const params = {
    role: "worker",
    work_dir: join(dir, "work"),
    prompt: "say hi",
    session_id: SESSION,
    resume: false,
    extra_args: ["--effort", "high", "-m", "a/b"],
    model: "c/d",
    log_path: logPath,
  };
  const { response, stderr } = await call(request("run", params), env);
  assert.deepEqual(response, { result: { text: "hi there" } }, stderr);
  assert.deepEqual(lines("argv.jsonl"), [{ argv: ["rpc", "--yolo", "--effort", "high", "-m", "a/b"], OI_NO_UPDATE: "1" }]);
  const sent = lines("record.jsonl");
  assert.equal(sent[0].params.info.name, "openbee-engine-oi");
  assert.equal(sent.find((m) => m.method === "session/new").params.cwd, join(dir, "work"));
  assert.equal(sent.find((m) => m.method === "session/set_config_option").params.value, "a/b");
  assert.equal(readFileSync(join(dir, "state", "sessions", SESSION), "utf8"), "s_oi_1");

  const transcript = await call(request("transcript", { log_path: logPath }), env);
  const [tool, ...rest] = transcript.response.result.steps;
  assert.equal(typeof tool.duration_ms, "number");
  assert.ok(tool.duration_ms >= 0);
  delete tool.duration_ms;
  assert.deepEqual([tool, ...rest], [
    { type: "tool", kind: "edit", name: "edit", summary: "a.txt", diff: "-x\n+y", output: "edited", status: "done" },
    { type: "text", text: "hi there" },
  ]);
});

test("run uses the worker model without -m", { skip: !posix }, async () => {
  const { dir, env, request, lines } = setup("model", { models: ["c/d"], turn });
  const params = { role: "bee", work_dir: join(dir, "work"), prompt: "x", session_id: SESSION, resume: false, extra_args: [], model: "c/d", log_path: join(dir, "exec.log") };
  const { response } = await call(request("run", params), env);
  assert.deepEqual(response, { result: { text: "hi there" } });
  assert.equal(lines("record.jsonl").find((m) => m.method === "session/set_config_option").params.value, "c/d");
});

test("run without a model leaves the session's model alone", { skip: !posix }, async () => {
  const { dir, env, request, lines } = setup("nomodel", { turn });
  const params = { role: "worker", work_dir: join(dir, "work"), prompt: "x", session_id: SESSION, resume: false, extra_args: [], log_path: join(dir, "exec.log") };
  await call(request("run", params), env);
  assert.ok(!lines("record.jsonl").some((m) => m.method === "session/set_config_option"));
});
