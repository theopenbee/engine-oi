import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { MIN_VERSION, atLeast, engine, fallbackPath, findOi, parseVersion } from "../dist/oi.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "engine-oi-check-")));
after(() => rmSync(root, { recursive: true, force: true }));
const posix = process.platform !== "win32";

function fakeOi(dir, version) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "oi");
  writeFileSync(path, `#!/bin/sh\necho "oi ${version}"\n`);
  chmodSync(path, 0o755);
  return path;
}

async function withPath(value, fn) {
  const saved = process.env.PATH;
  process.env.PATH = value;
  try {
    return await fn();
  } finally {
    process.env.PATH = saved;
  }
}

test("minimum version", () => {
  assert.equal(MIN_VERSION, "0.1.15");
});

test("parseVersion", () => {
  assert.equal(parseVersion("oi 0.1.15"), "0.1.15");
  assert.equal(parseVersion("oi 0.2.0-dev"), "0.2.0");
  assert.equal(parseVersion("oi dev"), undefined);
  assert.equal(parseVersion(""), undefined);
});

test("atLeast", () => {
  assert.equal(atLeast("0.1.15", "0.1.15"), true);
  assert.equal(atLeast("0.1.14", "0.1.15"), false);
  assert.equal(atLeast("0.1.9", "0.1.15"), false);
  assert.equal(atLeast("0.2.0", "0.1.15"), true);
  assert.equal(atLeast("1.0.0", "0.1.15"), true);
});

test("fallbackPath", () => {
  assert.equal(fallbackPath("/home/u", "linux", {}), join("/home/u", ".local", "bin", "oi"));
  assert.equal(fallbackPath("C:\\Users\\u", "win32", { LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }), win32.join("C:\\Users\\u\\AppData\\Local", "Programs", "oi", "oi.exe"));
  assert.equal(fallbackPath("C:\\Users\\u", "win32", {}), win32.join("C:\\Users\\u", "AppData", "Local", "Programs", "oi", "oi.exe"));
});

test("findOi falls back to ~/.local/bin", { skip: !posix }, async () => {
  const home = join(root, "home");
  const oi = fakeOi(join(home, ".local", "bin"), "0.1.15");
  await withPath(join(root, "empty"), async () => {
    assert.equal(findOi({}, home), oi);
    assert.throws(() => findOi({}, join(root, "nohome")), /oi not found on PATH/);
    assert.throws(() => findOi({ path: join(root, "missing", "oi") }, home), /not found/);
  });
});

test("findOi prefers PATH and the path setting", { skip: !posix }, async () => {
  const onPath = fakeOi(join(root, "bin"), "0.1.15");
  const configured = fakeOi(join(root, "custom"), "0.1.15");
  await withPath(join(root, "bin"), async () => {
    assert.equal(findOi({}, join(root, "home")), onPath);
    assert.equal(findOi({ path: configured }, join(root, "home")), configured);
  });
});

test("check enforces the minimum version", { skip: !posix }, async () => {
  const old = fakeOi(join(root, "old"), "0.1.14");
  await assert.rejects(engine.check({ config: { path: old } }), /oi 0\.1\.15 or newer is required, found 0\.1\.14/);
  const ok = fakeOi(join(root, "ok"), "0.1.15");
  assert.deepEqual(await engine.check({ config: { path: ok } }), { version: "0.1.15", path: ok });
  const newer = fakeOi(join(root, "newer"), "0.3.2");
  assert.deepEqual(await engine.check({ config: { path: newer } }), { version: "0.3.2", path: newer });
});
