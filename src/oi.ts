import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, win32 } from "node:path";

import { acpTranscript, cliVersion, findCli, openSessionStore, runAcp } from "@theopenbee/engine-sdk";
import type { Engine } from "@theopenbee/engine-sdk";

export const MIN_VERSION = "0.1.15";
const BASE_ENV = { OI_NO_UPDATE: "1" };
const VERSION = String(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isExecutable(path: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (platform !== "win32") accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function fallbackPath(home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string {
  if (platform === "win32") {
    const local = env.LOCALAPPDATA ?? win32.join(home, "AppData", "Local");
    return win32.join(local, "Programs", "oi", "oi.exe");
  }
  return join(home, ".local", "bin", "oi");
}

export function findOi(
  config: Record<string, unknown>,
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  try {
    return findCli(config, "oi");
  } catch (err) {
    const configured = typeof config.path === "string" ? config.path.trim() : "";
    if (configured) throw err;
    const fallback = fallbackPath(home, platform, env);
    if (isExecutable(fallback, platform)) return fallback;
    throw err;
  }
}

export function parseVersion(output: string): string | undefined {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(output);
  return match ? `${match[1]}.${match[2]}.${match[3]}` : undefined;
}

export function atLeast(version: string, min: string): boolean {
  const a = version.split(".").map(Number);
  const b = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

export function runArgs(extraArgs: string[]): string[] {
  return ["rpc", "--yolo", ...extraArgs];
}

export function modelFromArgs(extraArgs: string[]): string | undefined {
  let model: string | undefined;
  for (let i = 0; i < extraArgs.length; i++) {
    const arg = extraArgs[i];
    if ((arg === "-m" || arg === "--model") && i + 1 < extraArgs.length) model = extraArgs[++i];
    else if (arg.startsWith("--model=")) model = arg.slice("--model=".length);
  }
  return model === "" ? undefined : model;
}

function markLines(text: unknown, marker: string): string[] {
  if (typeof text !== "string" || text === "") return [];
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines.map((line) => marker + line);
}

export function oiDiff(name: string, rawInput: unknown): string | undefined {
  if (!isObject(rawInput)) return undefined;
  let lines: string[] = [];
  if (name === "edit") lines = [...markLines(rawInput.old_string, "-"), ...markLines(rawInput.new_string, "+")];
  else if (name === "write") lines = markLines(rawInput.content, "+");
  return lines.length > 0 ? lines.join("\n") : undefined;
}

export const engine: Engine = {
  async check(req) {
    const path = findOi(req.config);
    const output = await cliVersion(path);
    const version = parseVersion(output);
    if (version === undefined) throw new Error(`cannot read the oi version from ${JSON.stringify(output)}`);
    if (!atLeast(version, MIN_VERSION)) throw new Error(`oi ${MIN_VERSION} or newer is required, found ${version}`);
    return { version, path };
  },

  async run(req) {
    const params = req.params;
    const extraArgs = params.extra_args ?? [];
    return runAcp({
      agent: "oi",
      command: findOi(req.config),
      args: runArgs(extraArgs),
      cwd: params.work_dir,
      env: BASE_ENV,
      prompt: params.prompt,
      logPath: params.log_path,
      sessions: openSessionStore(join(req.state_dir, "sessions")),
      sessionId: params.session_id,
      resume: params.resume,
      model: modelFromArgs(extraArgs) ?? (params.model || undefined),
      mcp: params.mcp,
      clientInfo: { name: "openbee-engine-oi", version: VERSION },
    });
  },

  async usage() {
    return {};
  },

  async transcript(req) {
    return acpTranscript(req.params.log_path, { diff: oiDiff });
  },
};
