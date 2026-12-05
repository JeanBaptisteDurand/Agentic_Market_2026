/**
 * Discovery: the machines' URLs from our indexer (`<apiBaseUrl>/api/machines`), written to the
 * CLI's `config.json` so that a fresh clone reaches our live deployment with no setting.
 *
 * - Only a **verified** machine counts (`verified: true`, and `status: "verified"` when given), and
 *   only its `publicUrl` when it is a public https URL (sdk `publicMachineUrl`): no IP literal, no
 *   `localhost`, no `.invalid`, no user, query or fragment. Roles: `inference` → `gatewayUrl`,
 *   `fleet-host` → `fleetHostUrl`, `skill:<id>` → `skillMachines.<id>`. Two verified machines for one
 *   role: the newest admission wins.
 * - A URL is only an address. Before any sealed byte or any payment, the CLI still checks the
 *   machine's key on `EnclaveRegistry` and its ERC-8004 `agentWallet` (I1, I16): a machine that fails
 *   is never used, whatever the indexer says.
 * - Never over a value the person set: a setting from the environment, or in `config.json` and not
 *   listed in its `discovered` field, is kept. Settings that discovery wrote are listed in
 *   `discovered` and follow the newest listing. A machine absent from the listing leaves its
 *   setting as it was (the indexer may be down; the check on Hedera still decides).
 */
import { BRAND, SkillIdSchema, publicMachineUrl } from "@am/sdk";
import { z } from "zod";
import { configPath, envName, readSettings, resolveConfig, type Env, type ResolvedConfig } from "./config.ts";
import { ensurePrivateDir, readTextIfExists, writeAtomic } from "./secureFile.ts";

/** What the listing says, per setting. */
export type DiscoveredMachines = {
  gatewayUrl: string | null;
  fleetHostUrl: string | null;
  skillMachines: Record<string, string>;
  /** Verified machines with a public URL that the CLI does not use itself (the data seller): listed, never written. */
  others: Array<{ role: string; url: string }>;
  /** Listed machines left out: not verified, or no public https URL. */
  ignored: number;
};

const ListedMachineSchema = z.object({
  role: z.string().max(80),
  verified: z.boolean().optional(),
  status: z.string().max(40).optional(),
  publicUrl: z.unknown().optional(),
  admittedAt: z.string().max(40).optional(),
});
const ListingSchema = z.object({ machines: z.array(z.unknown()).max(1000) });

const DISCOVERY_TIMEOUT_MS = 10_000;

/** Reads `<apiBaseUrl>/api/machines` and keeps each verified machine's public URL by role. */
export async function readMachineListing(fetchFn: typeof globalThis.fetch, apiBaseUrl: string): Promise<{ ok: true; found: DiscoveredMachines } | { ok: false; reason: string }> {
  if (isUnsetMachineUrl(apiBaseUrl)) return { ok: false, reason: "no indexer is set" };
  let body: unknown;
  try {
    const response = await fetchFn(`${apiBaseUrl}/api/machines`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS) });
    if (!response.ok) return { ok: false, reason: `the indexer answered HTTP ${response.status}` };
    body = await response.json();
  } catch {
    return { ok: false, reason: "the indexer did not answer" };
  }
  const listing = ListingSchema.safeParse(body);
  if (!listing.success) return { ok: false, reason: "the indexer's answer is not a machine list" };

  const newest = new Map<string, { url: string; at: string }>();
  let ignored = 0;
  for (const raw of listing.data.machines) {
    const parsed = ListedMachineSchema.safeParse(raw);
    if (!parsed.success) {
      ignored += 1;
      continue;
    }
    const m = parsed.data;
    const url = publicMachineUrl(m.publicUrl);
    if (m.verified !== true || (m.status !== undefined && m.status !== "verified") || url === null) {
      ignored += 1;
      continue;
    }
    const at = m.admittedAt ?? "";
    const seen = newest.get(m.role);
    if (seen === undefined || at > seen.at) newest.set(m.role, { url, at });
  }

  const found: DiscoveredMachines = { gatewayUrl: null, fleetHostUrl: null, skillMachines: {}, others: [], ignored };
  for (const [role, { url }] of [...newest.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (role === "inference") found.gatewayUrl = url;
    else if (role === "fleet-host") found.fleetHostUrl = url;
    else if (role.startsWith("skill:") && SkillIdSchema.safeParse(role.slice("skill:".length)).success) found.skillMachines[role.slice("skill:".length)] = url;
    else found.others.push({ role, url });
  }
  return { ok: true, found };
}

export type DiscoveryChange = { key: string; role: string; url: string; action: "added" | "updated" | "unchanged" | "kept-yours" | "kept-environment" };

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The next `config.json` (as raw JSON: fields the CLI does not know are kept) and what changes. Pure:
 * `settings` is the file's JSON (null when absent).
 */
export function planDiscovery(settings: Json | null, found: DiscoveredMachines, env: Env): { next: Json; changes: DiscoveryChange[]; changed: boolean } {
  const next: Json = settings === null ? { version: 1 } : structuredClone(settings);
  const discovered = new Set(Array.isArray(next.discovered) ? next.discovered.filter((k): k is string => typeof k === "string") : []);
  const changes: DiscoveryChange[] = [];
  let changed = false;

  const apply = (key: string, role: string, url: string, current: unknown, fromEnv: boolean, write: (value: string) => void) => {
    if (fromEnv) {
      changes.push({ key, role, url, action: "kept-environment" });
      return;
    }
    if (current !== undefined && !discovered.has(key)) {
      changes.push({ key, role, url, action: "kept-yours" });
      return;
    }
    if (current === url) {
      changes.push({ key, role, url, action: "unchanged" });
      return;
    }
    write(url);
    discovered.add(key);
    changed = true;
    changes.push({ key, role, url, action: current === undefined ? "added" : "updated" });
  };

  const setEnv = (name: string) => {
    const v = env[envName(name)];
    return v !== undefined && v !== "";
  };
  if (found.gatewayUrl !== null) apply("gatewayUrl", "inference", found.gatewayUrl, next.gatewayUrl, setEnv("GATEWAY_URL"), (v) => (next.gatewayUrl = v));
  if (found.fleetHostUrl !== null) apply("fleetHostUrl", "fleet-host", found.fleetHostUrl, next.fleetHostUrl, setEnv("FLEET_HOST_URL"), (v) => (next.fleetHostUrl = v));
  for (const [id, url] of Object.entries(found.skillMachines)) {
    const skills = isObject(next.skillMachines) ? next.skillMachines : {};
    apply(`skillMachines.${id}`, `skill:${id}`, url, skills[id], false, (v) => {
      next.skillMachines = { ...skills, [id]: v };
    });
  }
  if (changed) next.discovered = [...discovered].sort();
  return { next, changes, changed };
}

export type DiscoveryResult = { config: ResolvedConfig; lines: string[]; changed: boolean; ok: boolean };

const LABEL: Record<DiscoveryChange["action"], string> = {
  added: "added",
  updated: "updated (the newest verified machine)",
  unchanged: "already set",
  "kept-yours": "yours in config.json, kept",
  "kept-environment": "set by the environment, kept",
};

/**
 * Reads the listing, writes what is missing to `config.json` (0600) unless `write` is false (a dry
 * run), and returns the configuration resolved again. Never throws for the network: an indexer that
 * does not answer leaves everything as it was, and says so.
 */
export async function discoverMachines(config: ResolvedConfig, deps: { fetch: typeof globalThis.fetch; env: Env; write: boolean }): Promise<DiscoveryResult> {
  const lines: string[] = [`Machines (listed by ${config.apiBaseUrl}/api/machines; each one is checked on Hedera before it gets anything)`];
  const listing = await readMachineListing(deps.fetch, config.apiBaseUrl);
  if (!listing.ok) {
    lines.push(`  Not discovered: ${listing.reason}. The machine URLs stay as they are.`);
    return { config, lines, changed: false, ok: false };
  }
  // The raw file, so that fields this version does not know survive; readSettings checks its shape first.
  await readSettings(config.configDir);
  const text = await readTextIfExists(configPath(config.configDir, "settings"));
  const raw = text === null ? null : (JSON.parse(text) as unknown);
  const plan = planDiscovery(isObject(raw) ? raw : null, listing.found, deps.env);
  const width = Math.max(12, ...plan.changes.map((c) => c.role.length), ...listing.found.others.map((o) => o.role.length));
  for (const c of plan.changes) {
    const action = !deps.write && (c.action === "added" || c.action === "updated") ? `would be ${c.action === "added" ? "added" : "updated"}` : LABEL[c.action];
    lines.push(`  ${c.role.padEnd(width)} ${c.url}  (${action})`);
  }
  for (const o of listing.found.others) lines.push(`  ${o.role.padEnd(width)} ${o.url}  (listed; not called by the ${BRAND.name} CLI)`);
  if (plan.changes.length === 0 && listing.found.others.length === 0) lines.push("  No verified machine with a public https URL is listed yet.");
  if (listing.found.ignored > 0) lines.push(`  ${listing.found.ignored} listed machine${listing.found.ignored === 1 ? "" : "s"} left out (not verified now, or no public https URL)`);
  if (plan.changed && deps.write) {
    await ensurePrivateDir(config.configDir);
    await writeAtomic(configPath(config.configDir, "settings"), `${JSON.stringify(plan.next, null, 2)}\n`);
    lines.push(`  Written to ${configPath(config.configDir, "settings")}`);
  } else if (plan.changed) {
    lines.push(`  Would be written to ${configPath(config.configDir, "settings")}`);
  }
  const resolved = plan.changed && deps.write ? await resolveConfig({ env: deps.env, home: config.home }) : config;
  return { config: resolved, lines, changed: plan.changed, ok: true };
}

/** A machine URL that no setting gave yet (the `.invalid` placeholders of `config.ts`). */
export function isUnsetMachineUrl(url: string): boolean {
  try {
    return new URL(url).hostname.endsWith(".invalid");
  } catch {
    return true;
  }
}

/** Was this setting written by discovery (so a newer listing may replace it)? */
export async function wasDiscovered(configDir: string, key: string): Promise<boolean> {
  const settings = await readSettings(configDir);
  return settings?.discovered?.includes(key) ?? false;
}

/**
 * Before the bridge starts (`up`, and `opencode` / `claude` when they start it): discovery runs when a
 * machine URL is missing, or when the gateway's URL came from discovery and its machine is no longer
 * admitted now (`gatewayAdmitted`, the I1 check). Otherwise nothing is read.
 */
export async function ensureMachines(
  config: ResolvedConfig,
  deps: { fetch: typeof globalThis.fetch; env: Env; log: (line: string) => void; gatewayAdmitted: (config: ResolvedConfig) => Promise<boolean> },
): Promise<ResolvedConfig> {
  const missing = isUnsetMachineUrl(config.gatewayUrl) || isUnsetMachineUrl(config.fleetHostUrl);
  const stale = !missing && (await wasDiscovered(config.configDir, "gatewayUrl")) && !(await deps.gatewayAdmitted(config).catch(() => false));
  if (!missing && !stale) return config;
  const result = await discoverMachines(config, { fetch: deps.fetch, env: deps.env, write: true });
  for (const line of result.lines) deps.log(line);
  return result.config;
}
