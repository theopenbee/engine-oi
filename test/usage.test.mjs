import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSessionStore } from "@theopenbee/engine-sdk";
import { collectUsage, engine, parseModels, sessionUsage } from "../dist/oi.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "engine-oi-usage-")));
after(() => rmSync(root, { recursive: true, force: true }));
const posix = process.platform !== "win32";

const TABLE = [
  "MODEL                                          API                   CONTEXT  MAX OUT    $/MTok in/out  ",
  "deepseek/deepseek-v4-flash                     openai-completions        1M     384k        0.14/0.28  ",
  "deepseek/deepseek-v4-pro                       openai-completions        1M     384k        0.43/0.87  ★",
  "",
  "anthropic/claude-opus-5-5                      anthropic-messages      200k      64k       5.00/25.00  ",
  "anthropic/claude-haiku-5-5                     anthropic-messages       1.0M   128.0k        0.10/0.50  reasoning images (no key) ← current",
  "",
].join("\n");

const assistant = (src, model, usage) => ({ kind: "assistant", payload: { role: "assistant", src, model, usage } });

const EXPORT = {
  format: "oi-checkpoint",
  version: 3,
  session: { id: "s_root", cwd: "/w" },
  events: [
    { kind: "user", payload: { text: "hi" } },
    assistant("openai-completions|deepseek/deepseek-v4-flash", "deepseek-v4-flash", {
      input_tokens: 1000,
      output_tokens: 50,
      cache_read_input_tokens: 600,
      cache_creation_input_tokens: 100,
      cost_usd: 0.001,
    }),
    assistant("openai-completions|deepseek/deepseek-v4-flash", "deepseek-v4-flash", { input_tokens: 400, output_tokens: 30, cache_read_input_tokens: 500 }),
    { kind: "compaction", payload: { summary: "...", usage: { input_tokens: 200, output_tokens: 20 } } },
  ],
  children: [
    { session: { id: "s_child", parent_session: "s_root" }, events: [assistant("", "deepseek-v4-pro", { input_tokens: 500, output_tokens: 10 })] },
  ],
  blobs: {},
};

test("parseModels reads the first column after the header, skipping models without a key", () => {
  assert.deepEqual(parseModels(TABLE), [
    { id: "deepseek/deepseek-v4-flash" },
    { id: "deepseek/deepseek-v4-pro" },
    { id: "anthropic/claude-opus-5-5" },
  ]);
  assert.deepEqual(parseModels(""), []);
});

test("sessionUsage sums per model without counting cache twice", () => {
  assert.deepEqual(sessionUsage(EXPORT), [
    { model: "deepseek/deepseek-v4-flash", input_tokens: 500, output_tokens: 100, cache_creation_tokens: 100, cache_read_tokens: 1100 },
    { model: "deepseek-v4-pro", input_tokens: 500, output_tokens: 10, cache_creation_tokens: 0, cache_read_tokens: 0 },
  ]);
  const mixed = {
    events: [
      assistant("openai-completions|deepseek/deepseek-v4-pro", "deepseek-v4-pro", { input_tokens: 10, output_tokens: 1 }),
      assistant(undefined, "deepseek-v4-pro", { input_tokens: 5, output_tokens: 1 }),
      assistant(undefined, "mystery", { input_tokens: 3, output_tokens: 1 }),
    ],
  };
  assert.deepEqual(sessionUsage(mixed), [
    { model: "deepseek/deepseek-v4-pro", input_tokens: 15, output_tokens: 2, cache_creation_tokens: 0, cache_read_tokens: 0 },
    { model: "mystery", input_tokens: 3, output_tokens: 1, cache_creation_tokens: 0, cache_read_tokens: 0 },
  ]);
  const compactionFirst = { events: [{ kind: "compaction", payload: { usage: { input_tokens: 7, output_tokens: 1 } } }] };
  assert.deepEqual(sessionUsage(compactionFirst), [{ model: "", input_tokens: 7, output_tokens: 1, cache_creation_tokens: 0, cache_read_tokens: 0 }]);
  assert.deepEqual(sessionUsage({}), []);
  assert.deepEqual(sessionUsage(null), []);
});

test("collectUsage exports mapped sessions only", { skip: !posix }, async () => {
  const dir = join(root, "collect");
  mkdirSync(dir, { recursive: true });
  const exportFile = join(dir, "export.json");
  writeFileSync(exportFile, JSON.stringify(EXPORT));
  const fake = join(dir, "oi");
  writeFileSync(
    fake,
    `#!/bin/sh\nif [ "$1 $2 $3" = "checkpoint export s_root" ] && [ "$OI_NO_UPDATE" = 1 ]; then cat "${exportFile}"; exit 0; fi\necho "oi: NoSession" >&2\nexit 1\n`,
  );
  chmodSync(fake, 0o755);
  const store = openSessionStore(join(dir, "sessions"));
  store.set("openbee-1", "s_root");
  store.set("openbee-2", "s_missing");
  const usage = await collectUsage(fake, store, ["openbee-1", "openbee-2", "openbee-3"]);
  assert.deepEqual(Object.keys(usage), ["openbee-1"]);
  assert.equal(usage["openbee-1"].length, 2);
});

test("models lists what oi models prints", { skip: !posix }, async () => {
  const dir = join(root, "models");
  mkdirSync(dir, { recursive: true });
  const fake = join(dir, "oi");
  writeFileSync(join(dir, "table.txt"), TABLE);
  writeFileSync(fake, `#!/bin/sh\n[ "$1" = models ] && cat "${join(dir, "table.txt")}"\n`);
  chmodSync(fake, 0o755);
  assert.deepEqual(await engine.models({ config: { path: fake } }), [
    { id: "deepseek/deepseek-v4-flash" },
    { id: "deepseek/deepseek-v4-pro" },
    { id: "anthropic/claude-opus-5-5" },
  ]);
});
