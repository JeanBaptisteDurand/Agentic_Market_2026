/**
 * OpenCode's configuration (spec S3 § 1, step 8), in the format of the installed version:
 * - **2.x**: `providers.<name> = { name, env, package: "@opencode/ai/providers/openai-compatible",
 *   settings: { baseURL }, models }` and `mcp.servers.<name> = { type: "local", command, environment }`;
 * - **1.x**: `provider.<name> = { npm: "@ai-sdk/openai-compatible", name, options: { baseURL }, models }`
 *   and `mcp.<name> = { type: "local", command, enabled, environment }`.
 * OpenCode 1 is never pointed at a file in the 2.x shape (VERIFIED, migrate-v1).
 *
 * The bridge's local token goes in the provider's key, **as a reference to the 0600 file**, never as
 * its value: `{file:<absolute path of bridge-token>}`, in `options.apiKey` (1.x) and `settings.apiKey`
 * (2.x). Both versions replace `{file:…}` with the file's trimmed contents when they load the config
 * (VERIFIED in the shipped code of 1.19.6 and 2.4.4, docs/ai/journal/2026-12-04-hardlocal.md), and the
 * OpenAI-compatible provider sends it as `authorization: Bearer`. So opencode.json holds no secret.
 *
 * Only our own entries change. A changed file is backed up first; a re-run that changes
 * nothing writes nothing (no new backup). A `.jsonc` file is never rewritten (its comments
 * would be lost): the snippet to add is printed instead.
 */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { BRAND } from "@am/sdk";
import { soldModels } from "../config.ts";
import { readTextIfExists, writeAtomic } from "../secureFile.ts";
import type { Version } from "./exec.ts";

export type OpenCodeFormat = "1.x" | "2.x";

export function formatFor(version: Version): OpenCodeFormat {
  return version.major >= 2 ? "2.x" : "1.x";
}

export type OpenCodeEntries = {
  bridgeBaseUrl: string;
  /** The provider's key: `{file:<path>}` of the bridge's 0600 token file (`tokenFileReference`), never the token; null when the path cannot be referenced. */
  apiKey: string | null;
  /** Extra environment for the MCP server (the config folder, when it is not the default one). */
  mcpEnvironment: Record<string, string>;
  /** The MCP server command (`mcpCommand.ts`): this CLI by absolute paths, never an npm name we do not own. */
  mcpCommand: string[];
};

const models = () => Object.fromEntries(soldModels().map((m) => [m.id, { name: m.name }]));

/**
 * OpenCode's reference to the token file. OpenCode finds references with `/\{file:[^}]+\}/` in the raw
 * text, before JSON parsing: a path with `}`, a quote, a backslash or a control character would not
 * survive that, so it is refused (null) and `init` asks for the snippet to be added by hand.
 */
export function tokenFileReference(path: string): string | null {
  if (!path.startsWith("/") || /[}"\\\u0000-\u001f\u007f]/.test(path)) return null;
  return `{file:${path}}`;
}

/** What the snippet shows when the token's path cannot be referenced (the person writes it by hand). */
export const TOKEN_REFERENCE_PLACEHOLDER = "{file:<the absolute path of your bridge-token file>}";

export function providerEntry(format: OpenCodeFormat, entries: OpenCodeEntries): Record<string, unknown> {
  const name = `${BRAND.displayName} (sealed machines on Hedera)`;
  const apiKey = entries.apiKey ?? TOKEN_REFERENCE_PLACEHOLDER;
  if (format === "2.x") {
    return { name, env: [], package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: entries.bridgeBaseUrl, apiKey }, models: models() };
  }
  return { npm: "@ai-sdk/openai-compatible", name, options: { baseURL: entries.bridgeBaseUrl, apiKey }, models: models() };
}

export function mcpEntry(format: OpenCodeFormat, entries: OpenCodeEntries): Record<string, unknown> {
  if (format === "2.x") return { type: "local", command: [...entries.mcpCommand], environment: { ...entries.mcpEnvironment } };
  return { type: "local", command: [...entries.mcpCommand], enabled: true, environment: { ...entries.mcpEnvironment } };
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** Applies our entries for `format` to a config object, and removes our entries of the other format. */
export function applyEntries(config: Json, format: OpenCodeFormat, entries: OpenCodeEntries): Json {
  const next: Json = structuredClone(config);
  const name = BRAND.name;
  const ensure = (key: string): Json => {
    if (!isObject(next[key])) next[key] = {};
    return next[key] as Json;
  };
  /** Removes our entry from `container`, and the container itself when nothing else was in it. */
  const removeOurs = (container: Json | undefined, parent: Json, parentKey: string) => {
    if (!container || !(name in container)) return;
    delete container[name];
    if (Object.keys(container).length === 0) delete parent[parentKey];
  };
  if (format === "2.x") {
    ensure("providers")[name] = providerEntry(format, entries);
    const mcp = ensure("mcp");
    if (!isObject(mcp.servers)) mcp.servers = {};
    (mcp.servers as Json)[name] = mcpEntry(format, entries);
    // Our 1.x entries, if a former run wrote them.
    removeOurs(isObject(next.provider) ? next.provider : undefined, next, "provider");
    if (isObject(mcp[name])) delete mcp[name];
  } else {
    ensure("provider")[name] = providerEntry(format, entries);
    const mcp = ensure("mcp");
    mcp[name] = mcpEntry(format, entries);
    // Our 2.x entries, if a former run wrote them: OpenCode 1 must not read a 2.x shape.
    removeOurs(isObject(next.providers) ? next.providers : undefined, next, "providers");
    if (isObject(mcp.servers)) removeOurs(mcp.servers, mcp, "servers");
  }
  return next;
}

export function openCodeConfigDir(env: Record<string, string | undefined>, home: string): string {
  return join(env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME !== "" ? env.XDG_CONFIG_HOME : join(home, ".config"), "opencode");
}

export type OpenCodePlan =
  | { action: "create" | "update" | "unchanged"; path: string; backupPath: string | null; content: string; format: OpenCodeFormat }
  | { action: "manual"; path: string; reason: string; snippet: string; format: OpenCodeFormat };

const stamp = (now: Date) => now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");

/** What `init` would do to OpenCode's file (no write). */
export async function planOpenCode(options: { dir: string; format: OpenCodeFormat; entries: OpenCodeEntries; now?: Date }): Promise<OpenCodePlan> {
  const jsonPath = join(options.dir, "opencode.json");
  const jsoncPath = join(options.dir, "opencode.jsonc");
  const snippet = JSON.stringify(applyEntries({}, options.format, options.entries), null, 2);
  if (options.entries.apiKey === null) {
    return { action: "manual", path: jsonPath, reason: "the path of the bridge's local token cannot be written as an OpenCode file reference", snippet, format: options.format };
  }
  const existing = await readTextIfExists(jsonPath);
  if (existing === null && (await readTextIfExists(jsoncPath)) !== null) {
    return { action: "manual", path: jsoncPath, reason: "opencode.jsonc has comments that a rewrite would lose", snippet, format: options.format };
  }
  if (existing === null) return { action: "create", path: jsonPath, backupPath: null, content: `${snippet}\n`, format: options.format };
  let parsed: unknown;
  try {
    parsed = JSON.parse(existing);
  } catch {
    return { action: "manual", path: jsonPath, reason: "opencode.json is not plain JSON (comments?)", snippet, format: options.format };
  }
  if (!isObject(parsed)) return { action: "manual", path: jsonPath, reason: "opencode.json is not a JSON object", snippet, format: options.format };
  const next = applyEntries(parsed, options.format, options.entries);
  if (JSON.stringify(next) === JSON.stringify(parsed)) return { action: "unchanged", path: jsonPath, backupPath: null, content: existing, format: options.format };
  return {
    action: "update",
    path: jsonPath,
    backupPath: `${jsonPath}.${BRAND.name}-backup-${stamp(options.now ?? new Date())}`,
    content: `${JSON.stringify(next, null, 2)}\n`,
    format: options.format,
  };
}

/** Writes the plan: the backup first (same mode as the original), then the new file. */
export async function applyOpenCodePlan(plan: OpenCodePlan): Promise<void> {
  if (plan.action === "manual" || plan.action === "unchanged") return;
  if (plan.action === "update" && plan.backupPath !== null) {
    const original = await readTextIfExists(plan.path);
    const mode = (await stat(plan.path)).mode & 0o777;
    if (original !== null) await writeAtomic(plan.backupPath, original, mode);
    await writeAtomic(plan.path, plan.content, mode);
    return;
  }
  await writeAtomic(plan.path, plan.content, 0o644);
}
