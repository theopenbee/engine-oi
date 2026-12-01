import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const readJson = (name) => JSON.parse(readFileSync(join(root, name), "utf8"));

test("manifest describes the oi engine", () => {
  assert.deepEqual(readJson("openbee.plugin.json"), {
    protocol_version: 1,
    type: "engine",
    id: "oi",
    name: { en: "oi", zh: "oi" },
    description: { en: "Runs tasks with oi", zh: "用 oi 执行任务" },
    command: ["node", "dist/index.js"],
    icon: "icon.svg",
    config: [
      {
        key: "path",
        type: "string",
        label: { en: "oi path", zh: "oi 路径" },
        help: { en: "Leave empty to use oi on PATH or in ~/.local/bin", zh: "留空则使用 PATH 或 ~/.local/bin 里的 oi" },
      },
    ],
  });
});

test("package.json publishes dist, the icon and the manifest", () => {
  const pkg = readJson("package.json");
  assert.equal(pkg.name, "@theopenbee/engine-oi");
  assert.equal(pkg.version, "0.1.0");
  assert.equal(pkg.type, "module");
  assert.equal(pkg.license, "MIT");
  assert.deepEqual(pkg.files, ["dist", "icon.svg", "openbee.plugin.json"]);
  assert.equal(pkg.engines.node, ">=20");
  assert.equal(pkg.scripts.prepare, "npm run build");
  assert.equal(pkg.dependencies["@theopenbee/engine-sdk"], "^0.5.0");
  assert.deepEqual(pkg.publishConfig, { access: "public", registry: "https://registry.npmjs.org/" });
});

test("the icon is a one-colour SVG", () => {
  const icon = readFileSync(join(root, "icon.svg"), "utf8");
  assert.match(icon, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 64 64">/);
  assert.match(icon, /currentColor/);
  assert.doesNotMatch(icon, /#[0-9a-fA-F]{3,6}\b/);
  assert.doesNotMatch(icon, /<script|<foreignObject|\bon\w+=|href=/i);
  assert.ok(icon.length <= 32 * 1024);
});

test("the build output exists", () => {
  assert.ok(existsSync(join(root, "dist", "index.js")));
  assert.ok(existsSync(join(root, "dist", "oi.js")));
});

test("npm pack ships the plugin files", () => {
  const [pack] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: root, encoding: "utf8" }));
  const files = pack.files.map((f) => f.path);
  for (const want of ["dist/index.js", "dist/oi.js", "icon.svg", "openbee.plugin.json", "package.json"]) {
    assert.ok(files.includes(want), `${want} missing from ${files.join(", ")}`);
  }
});
