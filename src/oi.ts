import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, win32 } from "node:path";

import { cliVersion, findCli } from "@theopenbee/engine-sdk";
import type { Engine } from "@theopenbee/engine-sdk";

export const MIN_VERSION = "0.1.15";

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

export const engine: Engine = {
  async check(req) {
    const path = findOi(req.config);
    const output = await cliVersion(path);
    const version = parseVersion(output);
    if (version === undefined) throw new Error(`cannot read the oi version from ${JSON.stringify(output)}`);
    if (!atLeast(version, MIN_VERSION)) throw new Error(`oi ${MIN_VERSION} or newer is required, found ${version}`);
    return { version, path };
  },

  async run() {
    throw new Error("not implemented");
  },

  async usage() {
    return {};
  },
};
