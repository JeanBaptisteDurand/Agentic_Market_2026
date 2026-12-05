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
 * With them, the person's entry points (`../opencode/commands.ts`): the slash commands `/sealy…`
 * (1.x `command.<name> = { description, template }`, 2.x `commands.<name>`, same fields) and the
 * agent `sealy` (1.x `agent.sealy = { description, mode, model, prompt }`, 2.x `agents.sealy` with
 * `system` for `prompt`). Both versions also read the other's keys (VERIFIED with 1.18.35 and 2.4.4,
 * `opencode debug config`); we write the native ones. A command or agent of one of our names that the
 * person changed is kept: an entry is ours only when it is what we would write now, or what a former
 * run wrote (its sha256 is in `opencode-entries.json` of our config folder, `ownedPath`).
 *
 * Only our own entries change. A changed file is backed up first; a re-run that changes
 * nothing writes nothing (no new backup). A `.jsonc` file is never rewritten (its comments
 * would be lost): the snippet to add is printed instead.
 */
import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { BRAND } from "@am/sdk";
import { soldModels } from "../config.ts";
import { AGENT_NAME, sealyAgent, sealyCommands, type SealyContext } from "../opencode/commands.ts";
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
  /** The `/sealy…` commands and the `sealy` agent; absent: neither is written. */
  sealy?: SealyContext | null;
  /** Where we remember the commands and agent we wrote (`opencode-entries.json`, 0600); absent: only exact matches count as ours. */
  ownedPath?: string | null;
};

/** The file of our config folder that remembers the commands and agent we wrote. */
export const OWNED_ENTRIES_FILE = "opencode-entries.json";

/** sha256 of each entry we wrote, by `command:<name>` or `agent:<name>` (the last few of each). */
export type OwnedEntries = Record<string, string[]>;
const OWNED_KEEP = 10;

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

export const entryHash = (entry: unknown): string => createHash("sha256").update(JSON.stringify(entry)).digest("hex");

const deepEqual = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The keys of commands and agents in each format. */
const KEYS = { "1.x": { command: "command", agent: "agent" }, "2.x": { command: "commands", agent: "agents" } } as const;

export type SealyApplied = { kept: string[]; written: Record<string, string> };

/**
 * Writes our commands and agent for `format` into `next` (mutated): an entry of one of our names is
 * replaced only when it is ours (what we write now in either format, or a hash in `owned`); otherwise
 * it is the person's and is kept, in both formats' keys. Our entry under the other format's key goes.
 */
export function applySealy(next: Json, format: OpenCodeFormat, sealy: SealyContext, owned: OwnedEntries = {}): SealyApplied {
  const other: OpenCodeFormat = format === "2.x" ? "1.x" : "2.x";
  const commands = sealyCommands(sealy);
  const wanted: Array<{ kind: "command" | "agent"; name: string; mine: unknown; theirs: unknown }> = [
    ...Object.entries(commands).map(([name, entry]) => ({ kind: "command" as const, name, mine: entry, theirs: entry })),
    { kind: "agent", name: AGENT_NAME, mine: sealyAgent(format, sealy), theirs: sealyAgent(other, sealy) },
  ];
  const kept: string[] = [];
  const written: Record<string, string> = {};
  for (const w of wanted) {
    const ownKey = KEYS[format][w.kind];
    const otherKey = KEYS[other][w.kind];
    const id = `${w.kind}:${w.name}`;
    const isOurs = (entry: unknown) => deepEqual(entry, w.mine) || deepEqual(entry, w.theirs) || (owned[id] ?? []).includes(entryHash(entry));
    const at = (key: string): unknown => (isObject(next[key]) ? (next[key] as Json)[w.name] : undefined);
    const current = at(ownKey);
    const previous = at(otherKey);
    if ((current !== undefined && !isOurs(current)) || (previous !== undefined && !isOurs(previous))) {
      kept.push(w.kind === "agent" ? `agent ${w.name}` : `/${w.name}`);
      continue;
    }
    if (!isObject(next[ownKey])) next[ownKey] = {};
    (next[ownKey] as Json)[w.name] = structuredClone(w.mine);
    if (previous !== undefined) {
      const container = next[otherKey] as Json;
      delete container[w.name];
      if (Object.keys(container).length === 0) delete next[otherKey];
    }
    written[id] = entryHash(w.mine);
  }
  return { kept, written };
}

/** Applies our entries for `format` to a config object, and removes our entries of the other format. */
export function applyEntries(config: Json, format: OpenCodeFormat, entries: OpenCodeEntries, options: { sealy?: boolean; owned?: OwnedEntries } = {}): Json {
  return applyAll(config, format, entries, options).next;
}

function applyAll(config: Json, format: OpenCodeFormat, entries: OpenCodeEntries, options: { sealy?: boolean; owned?: OwnedEntries } = {}): { next: Json; sealy: SealyApplied } {
  const next = applyBase(config, format, entries);
  const sealy = entries.sealy && options.sealy !== false ? applySealy(next, format, entries.sealy, options.owned) : { kept: [], written: {} };
  return { next, sealy };
}

function applyBase(config: Json, format: OpenCodeFormat, entries: OpenCodeEntries): Json {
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
  | {
      action: "create" | "update" | "unchanged";
      path: string;
      backupPath: string | null;
      content: string;
      format: OpenCodeFormat;
      /** Our commands or agent the person changed, kept as they are (`/sealy-skills`, `agent sealy`). */
      kept: string[];
      /** The record of what we wrote, when it changes (written after the config). */
      owned: { path: string; content: string } | null;
    }
  | { action: "manual"; path: string; reason: string; snippet: string; format: OpenCodeFormat };

async function readOwned(path: string | null | undefined): Promise<{ text: string | null; owned: OwnedEntries }> {
  if (!path) return { text: null, owned: {} };
  const text = await readTextIfExists(path).catch(() => null);
  if (text === null) return { text, owned: {} };
  try {
    const parsed = JSON.parse(text) as { v?: unknown; entries?: unknown };
    if (parsed.v !== 1 || !isObject(parsed.entries)) return { text, owned: {} };
    const owned: OwnedEntries = {};
    for (const [key, value] of Object.entries(parsed.entries)) {
      if (Array.isArray(value)) owned[key] = value.filter((h): h is string => typeof h === "string" && /^[0-9a-f]{64}$/.test(h));
    }
    return { text, owned };
  } catch {
    return { text, owned: {} };
  }
}

function ownedUpdate(path: string | null | undefined, before: { text: string | null; owned: OwnedEntries }, written: Record<string, string>): { path: string; content: string } | null {
  if (!path) return null;
  const entries: OwnedEntries = structuredClone(before.owned);
  for (const [key, hash] of Object.entries(written)) {
    const list = (entries[key] ?? []).filter((h) => h !== hash);
    entries[key] = [...list, hash].slice(-OWNED_KEEP);
  }
  const content = `${JSON.stringify({ v: 1, entries }, null, 2)}\n`;
  return content === before.text ? null : { path, content };
}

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
  const ownedBefore = await readOwned(options.entries.ownedPath);
  if (existing === null) {
    const created = applyAll({}, options.format, options.entries, { owned: ownedBefore.owned });
    return { action: "create", path: jsonPath, backupPath: null, content: `${JSON.stringify(created.next, null, 2)}\n`, format: options.format, kept: [], owned: ownedUpdate(options.entries.ownedPath, ownedBefore, created.sealy.written) };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(existing);
  } catch {
    return { action: "manual", path: jsonPath, reason: "opencode.json is not plain JSON (comments?)", snippet, format: options.format };
  }
  if (!isObject(parsed)) return { action: "manual", path: jsonPath, reason: "opencode.json is not a JSON object", snippet, format: options.format };
  const { next, sealy } = applyAll(parsed, options.format, options.entries, { owned: ownedBefore.owned });
  const owned = ownedUpdate(options.entries.ownedPath, ownedBefore, sealy.written);
  if (JSON.stringify(next) === JSON.stringify(parsed)) return { action: "unchanged", path: jsonPath, backupPath: null, content: existing, format: options.format, kept: sealy.kept, owned };
  return {
    action: "update",
    path: jsonPath,
    backupPath: `${jsonPath}.${BRAND.name}-backup-${stamp(options.now ?? new Date())}`,
    content: `${JSON.stringify(next, null, 2)}\n`,
    format: options.format,
    kept: sealy.kept,
    owned,
  };
}

/** Writes the plan: the backup first (same mode as the original), then the new file, then the record of what we wrote. */
export async function applyOpenCodePlan(plan: OpenCodePlan): Promise<void> {
  if (plan.action === "manual") return;
  if (plan.action === "update" && plan.backupPath !== null) {
    const original = await readTextIfExists(plan.path);
    const mode = (await stat(plan.path)).mode & 0o777;
    if (original !== null) await writeAtomic(plan.backupPath, original, mode);
    await writeAtomic(plan.path, plan.content, mode);
  } else if (plan.action !== "unchanged") {
    await writeAtomic(plan.path, plan.content, 0o644);
  }
  if (plan.owned !== null) await writeAtomic(plan.owned.path, plan.owned.content, 0o600);
}
