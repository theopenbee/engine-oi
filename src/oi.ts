import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, win32 } from "node:path";

import { acpTranscript, cliVersion, execCli, findCli, log, openSessionStore, runAcp } from "@theopenbee/engine-sdk";
import type { Engine, ModelInfo, SessionStore, TokenUsage } from "@theopenbee/engine-sdk";

export const MIN_VERSION = "0.1.15";
const BASE_ENV = { OI_NO_UPDATE: "1" };
const MODELS_TIMEOUT_MS = 20_000;
const EXPORT_TIMEOUT_MS = 20_000;
const EXPORT_CONCURRENCY = 8;
const USAGE_BUDGET_MS = 50_000;
const MAX_BUFFER = 512 * 1024 * 1024;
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

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function lastLine(text: string): string {
  return text.trim().split(/\r?\n/).pop()?.trim() ?? "";
}

function oi(command: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execCli(
      command,
      args,
      { timeout, killSignal: "SIGKILL", maxBuffer: MAX_BUFFER, windowsHide: true, env: { ...process.env, ...BASE_ENV } },
      (err, stdout, stderr) => {
        if (err) reject(new Error(lastLine(String(stderr)) || errorMessage(err)));
        else resolve(String(stdout));
      },
    );
  });
}

export function parseModels(output: string): ModelInfo[] {
  const lines = output.split(/\r?\n/);
  const header = lines.findIndex((line) => line.trimStart().startsWith("MODEL"));
  return lines
    .slice(header + 1)
    .filter((line) => !line.includes("(no key)"))
    .map((line) => line.trim().split(/\s+/)[0] ?? "")
    .filter((id) => id !== "")
    .map((id) => ({ id }));
}

function srcRef(payload: JsonObject): string {
  const src = typeof payload.src === "string" ? payload.src : "";
  return src.includes("|") ? src.slice(src.indexOf("|") + 1) : "";
}

function eventModel(payload: JsonObject, refs: Set<string>): string {
  const ref = srcRef(payload);
  if (ref !== "") return ref;
  const bare = typeof payload.model === "string" ? payload.model : "";
  if (bare === "") return "";
  const match = [...refs].filter((r) => r.endsWith("/" + bare));
  return match.length === 1 ? match[0] : bare;
}

export function sessionUsage(exported: unknown): TokenUsage[] {
  if (!isObject(exported)) return [];
  const byModel = new Map<string, TokenUsage>();
  const lists = [exported.events, ...(Array.isArray(exported.children) ? exported.children.map((c) => (isObject(c) ? c.events : undefined)) : [])];
  const refs = new Set<string>();
  for (const events of lists) {
    if (!Array.isArray(events)) continue;
    for (const event of events) {
      if (isObject(event) && event.kind === "assistant" && isObject(event.payload) && srcRef(event.payload) !== "") refs.add(srcRef(event.payload));
    }
  }
  for (const events of lists) {
    if (!Array.isArray(events)) continue;
    let model = "";
    for (const event of events) {
      if (!isObject(event) || !isObject(event.payload)) continue;
      if (event.kind !== "assistant" && event.kind !== "compaction") continue;
      if (event.kind === "assistant") model = eventModel(event.payload, refs) || model;
      const usage = isObject(event.payload.usage) ? event.payload.usage : {};
      const cacheRead = count(usage.cache_read_input_tokens);
      const cacheWrite = count(usage.cache_creation_input_tokens);
      let total = byModel.get(model);
      if (!total) {
        total = { model, input_tokens: 0, output_tokens: 0, cache_creation_tokens: 0, cache_read_tokens: 0 };
        byModel.set(model, total);
      }
      total.input_tokens += Math.max(0, count(usage.input_tokens) - cacheRead - cacheWrite);
      total.output_tokens += count(usage.output_tokens);
      total.cache_creation_tokens += cacheWrite;
      total.cache_read_tokens += cacheRead;
    }
  }
  return [...byModel.values()];
}

export async function collectUsage(
  command: string,
  store: SessionStore,
  sessionIds: string[],
  options: { concurrency?: number; budgetMs?: number } = {},
): Promise<Record<string, TokenUsage[]>> {
  const jobs = [...new Set(sessionIds)].flatMap((id) => {
    const oiId = store.get(id);
    return oiId === undefined ? [] : [{ id, oiId }];
  });
  const deadline = Date.now() + (options.budgetMs ?? USAGE_BUDGET_MS);
  const found: Record<string, TokenUsage[]> = {};
  let skipped = 0;
  let next = 0;
  const work = async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        skipped++;
        continue;
      }
      try {
        const exported = JSON.parse(await oi(command, ["checkpoint", "export", job.oiId], Math.min(EXPORT_TIMEOUT_MS, remaining)));
        found[job.id] = sessionUsage(exported);
      } catch (err) {
        const message = errorMessage(err);
        if (!message.includes("NoSession")) log.warn(`export oi session ${job.oiId} failed: ${message}`);
      }
    }
  };
  const workers = Math.max(1, Math.min(options.concurrency ?? EXPORT_CONCURRENCY, jobs.length));
  await Promise.all(Array.from({ length: workers }, work));
  if (skipped > 0) log.warn(`usage ran out of time, ${skipped} sessions were not read`);
  return Object.fromEntries(jobs.filter((job) => found[job.id]).map((job) => [job.id, found[job.id]]));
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

  async usage(req) {
    return collectUsage(findOi(req.config), openSessionStore(join(req.state_dir, "sessions")), req.params.session_ids ?? []);
  },

  async models(req) {
    return parseModels(await oi(findOi(req.config), ["models"], MODELS_TIMEOUT_MS));
  },

  async transcript(req) {
    return acpTranscript(req.params.log_path, { diff: oiDiff });
  },
};
