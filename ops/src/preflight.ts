/**
 * The checks before any deploy (runbook step 0). Read-only, public data only, and **no value is
 * ever printed**: settings are named with "set" or "missing", accounts by the setting that holds
 * them, keys by "matches" or "differs". The output is safe to paste in a chat.
 */
import { existsSync, readFileSync } from "node:fs";
import { HEDERA_TESTNET, HEDERA_TESTNET_EXTERNAL, createJsonRpcClient, createMirrorNodeClient, formatHbar, formatUsdc, isEntityId, type FetchLike } from "@am/sdk";
import { z } from "zod";
import { DeploymentsFileError, TOPIC_NAMES, externalDifferences, readDeployments } from "./deploymentsFile.ts";
import { NetworkRefused, setting, type Env } from "./env.ts";
import { KeyError, readPrivateKey } from "./keys.ts";
import { HEDERA_LOCAL_CHAIN_ID, localRehearsal, type LocalNetwork } from "./localRehearsal.ts";

/** Keys read by forge's `vm.envUint` (deploy.sh, AllowImage.s.sol): forge refuses a hex key without its `0x`. */
export const FORGE_KEY_NAMES = ["PLATFORM_PRIVATE_KEY", "VAULT_DEPLOYER_PRIVATE_KEY"] as const;

/**
 * Circle USDC's token id for the checks: testnet's constant, or in the guarded local mode the local stand-in
 * (the local deployments file's `external.usdc`, else `REHEARSAL_EXTERNAL_FILE`'s `usdc`), or null if unknown.
 */
export function usdcTokenIdOf(env: Env, deploymentsPath: string): string | null {
  if (localRehearsal(env) === null) return HEDERA_TESTNET_EXTERNAL.usdc.tokenId;
  for (const [file, pick] of [
    [deploymentsPath, (j: Record<string, unknown>) => (j["external"] as { usdc?: { tokenId?: unknown } } | undefined)?.usdc?.tokenId],
    [setting(env, "REHEARSAL_EXTERNAL_FILE"), (j: Record<string, unknown>) => (j["usdc"] as { tokenId?: unknown } | undefined)?.tokenId],
  ] as const) {
    if (!file || !existsSync(file)) continue;
    try {
      const id = pick(JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>);
      if (typeof id === "string" && isEntityId(id)) return id;
    } catch {
      // not JSON: the next source
    }
  }
  return null;
}

export type Severity = "ok" | "info" | "warn" | "block";
export type Finding = { section: string; severity: Severity; text: string };

/** One account the platform needs: where its id and key are, and what it must hold. */
export type AccountSpec = {
  label: string;
  idName: string;
  /** null: a public account only (no key in the server's .env). */
  keyName: string | null;
  /** Least HBAR, in tinybars (ESTIMATED from the runbook's costs); below it is a blocker. */
  minTinybars: bigint;
  /** Least Circle USDC (base units); below it is a warning. */
  minUsdc: bigint;
  /** Must be associated with Circle USDC (receives a skill split, a grant, a payment). */
  usdcAssociated: boolean;
};

export type SettingGroup = { id: string; label: string; required: string[]; optional: string[]; accounts: AccountSpec[] };

const HBAR = 100_000_000n;
const USDC = 1_000_000n;

/**
 * The machines our operator runs: each gets `MACHINE_FUNDING_TINYBARS` (25 HBAR, enclave/deploy)
 * at its admission, and is admitted again (renewed) every 8 days.
 */
export const OPERATOR_MACHINES = ["gateway", "fleet host", "video-cut", "trapped-demo", "data seller"] as const;
/** HBAR (ESTIMATED): 25 per machine to fund it at admission. */
export const MACHINE_FUNDING_HBAR = 25n;
/**
 * HBAR (ESTIMATED) per machine for its admissions: route C ≈ 0.22 M gas (enclave/deploy README),
 * charged as used at 180 to 200 tinybars per gas ≈ 0.4 to 0.45 HBAR, plus ≈ 0.35 HBAR of machines
 * topic messages (17 proof chunks and a verdict, 0.008 to 0.021 HBAR each, measured 4 and 5/12),
 * counted ≈ 1 HBAR; twice (the admission, and one renewal before the finals on 10/12), plus a retry
 * with a new quote: 3.
 */
export const ADMISSION_HBAR_PER_MACHINE = 3n;
/** A margin for one machine deployed again (a new image: funded and admitted again): 25 + 3, rounded up. */
export const OPERATOR_MARGIN_HBAR = 30n;
/** 5 × 25 = 125 funding + 5 × 3 = 15 admissions and renewals + 30 margin = 170 HBAR. */
export const OPERATOR_MIN_HBAR = BigInt(OPERATOR_MACHINES.length) * (MACHINE_FUNDING_HBAR + ADMISSION_HBAR_PER_MACHINE) + OPERATOR_MARGIN_HBAR;

/**
 * The settings of the server's `.env`, grouped by what they are for (runbook order). Names are
 * the ones the code reads today (see `.env.example` and the lane journal for the mismatches).
 */
export const SETTING_GROUPS: readonly SettingGroup[] = [
  { id: "network", label: "Hedera testnet access", required: ["HEDERA_JSON_RPC_URL"], optional: ["HEDERA_NETWORK", "HEDERA_JSON_RPC_BACKUP_URL", "HEDERA_JSON_RPC_LAST_RESORT_URL", "MIRROR_NODE_URL", "HEDERA_MIRROR_NODE_URL"], accounts: [] },
  {
    id: "platform",
    label: "platform (deploys, owns the registries, allowImage, the topics)",
    required: ["PLATFORM_ACCOUNT_ID", "PLATFORM_PRIVATE_KEY"],
    optional: [],
    // deploys (≈ 3 contracts), allowImage per role and size, topics, the skills messages; route A would add ≈ 100 to 250
    accounts: [{ label: "platform", idName: "PLATFORM_ACCOUNT_ID", keyName: "PLATFORM_PRIVATE_KEY", minTinybars: 300n * HBAR, minUsdc: 0n, usdcAssociated: true }],
  },
  {
    id: "vault-deployer",
    label: "vault deployer (AgentVaultFactory, test vaults)",
    required: ["VAULT_DEPLOYER_ACCOUNT_ID", "VAULT_DEPLOYER_PRIVATE_KEY"],
    optional: [],
    accounts: [{ label: "vault deployer", idName: "VAULT_DEPLOYER_ACCOUNT_ID", keyName: "VAULT_DEPLOYER_PRIVATE_KEY", minTinybars: 30n * HBAR, minUsdc: 0n, usdcAssociated: false }],
  },
  {
    id: "operator",
    label: "machine operator (pays 25 HBAR per machine and the admissions; receives the operator part of each split)",
    required: ["OPERATOR_ID", "OPERATOR_KEY"],
    optional: ["MACHINES_TOPIC_KEY", "PCCS_URL", "PHALA_CLOUD_API_KEY"],
    accounts: [{ label: "machine operator", idName: "OPERATOR_ID", keyName: "OPERATOR_KEY", minTinybars: OPERATOR_MIN_HBAR * HBAR, minUsdc: 0n, usdcAssociated: true }],
  },
  { id: "machine-verifier", label: "machine verifier (route C admissions)", required: ["VERIFIER_KEY"], optional: ["MACHINE_VERIFIER_PUBLIC_KEY"], accounts: [] },
  {
    id: "skill-verifier",
    label: "skill verifier (services/verifier: setStatus, the verify topic)",
    // VERIFIER_REPORT_BASE_URL (https://<site domain>/verify-reports) is optional here: the domain may not be chosen at
    // step 1; the verifier itself refuses to set a status without it (runbook step 8.6)
    required: ["VERIFIER_ACCOUNT_ID", "VERIFIER_PRIVATE_KEY"],
    optional: ["VERIFIER_REPORT_BASE_URL", "VERIFIER_PUSH_REPOSITORY", "VERIFIER_MACHINE_TEMPLATE", "SKILL_VERIFIER_PUBLIC_KEY"],
    accounts: [{ label: "skill verifier", idName: "VERIFIER_ACCOUNT_ID", keyName: "VERIFIER_PRIVATE_KEY", minTinybars: 10n * HBAR, minUsdc: 0n, usdcAssociated: false }],
  },
  {
    id: "creator",
    label: "skill creator (publishes our two skills; receives the creator part of each split)",
    required: ["SKILL_CREATOR_ACCOUNT_ID", "SKILL_CREATOR_PRIVATE_KEY"],
    optional: [],
    accounts: [{ label: "skill creator", idName: "SKILL_CREATOR_ACCOUNT_ID", keyName: "SKILL_CREATOR_PRIVATE_KEY", minTinybars: 10n * HBAR, minUsdc: 0n, usdcAssociated: true }],
  },
  // REDPILL_API_KEY is not checked here: it lives only in the gateway's encrypted Phala secrets file
  // (S4), never in this .env; the gateway's readiness is its /model-attestation after admission
  { id: "machines", label: "machines at Phala (deploy)", required: ["PHALA_CLOUD_API_KEY"], optional: [], accounts: [] },
  {
    id: "faucet",
    label: "demo credit faucet (services/faucet)",
    required: ["FAUCET_ACCOUNT_ID", "FAUCET_PRIVATE_KEY"],
    optional: ["FAUCET_HBAR", "FAUCET_USDC", "FAUCET_DAILY_GRANTS", "FAUCET_DAILY_USDC"],
    // a day of grants: 40 × (1 HBAR + 0.50 USDC)
    accounts: [{ label: "faucet", idName: "FAUCET_ACCOUNT_ID", keyName: "FAUCET_PRIVATE_KEY", minTinybars: 45n * HBAR, minUsdc: 20n * USDC, usdcAssociated: true }],
  },
  {
    id: "demo-runner",
    label: "demo runner (the site's Try it button, 2 USDC at most)",
    required: ["DEMO_RUNNER_ACCOUNT_ID", "DEMO_RUNNER_PRIVATE_KEY", "DEMO_RUNNER_MACHINE_URL"],
    optional: [],
    accounts: [{ label: "demo runner", idName: "DEMO_RUNNER_ACCOUNT_ID", keyName: "DEMO_RUNNER_PRIVATE_KEY", minTinybars: 5n * HBAR, minUsdc: 50_000n, usdcAssociated: true }],
  },
  {
    id: "site",
    label: "site and indexer on the VPS",
    // API_SITE_URL, ATTACKER_SITE_ORIGINS and DEMO_RUNNER_ATTACKER_ORIGIN are set from SITE_DOMAIN by ops/vps/compose.yaml
    required: ["SITE_DOMAIN", "API_DEMO_OWNER"],
    optional: ["SEALCELL_EDGE_BIND", "WELL_KNOWN_AGENT_IDS", "WELL_KNOWN_MACHINES", "WELL_KNOWN_GATEWAY_URL", "WELL_KNOWN_MCP_URL"],
    // the demo owner launches the demo agent: HBAR for the agent and the launch, USDC for the AI budget
    accounts: [{ label: "demo owner", idName: "API_DEMO_OWNER", keyName: null, minTinybars: 40n * HBAR, minUsdc: 3n * USDC, usdcAssociated: true }],
  },
];

export const GROUP_IDS = SETTING_GROUPS.map((g) => g.id);

export type PreflightDeps = {
  fetch?: FetchLike;
  /** `git` in the env file's folder: "tracked", "ignored", "untracked", or null (not a repository). */
  gitStatusOf?: (path: string) => "tracked" | "ignored" | "untracked" | null;
  /** The env file's permission bits (`stat.mode & 0o777`), or null. */
  modeOf?: (path: string) => number | null;
};

const MirrorAccountSchema = z.object({
  account: z.string(),
  deleted: z.boolean().optional(),
  key: z.object({ _type: z.string(), key: z.string() }).nullable().optional(),
  /** The account's EVM alias, or its long-zero address when it has none: what contracts see as msg.sender. */
  evm_address: z.string().nullable().optional(),
  max_automatic_token_associations: z.number().int().optional(),
  balance: z.object({ balance: z.union([z.number(), z.string()]).transform((v) => BigInt(v)) }).optional(),
});
const TokenRelationsSchema = z.object({ tokens: z.array(z.object({ token_id: z.string(), balance: z.union([z.number(), z.string()]).transform((v) => BigInt(v)) })) });
const TokenInfoSchema = z.object({ token_id: z.string(), symbol: z.string().optional(), name: z.string().optional(), decimals: z.union([z.string(), z.number()]).optional() });

export type PreflightOptions = {
  env: Env;
  groups: readonly string[];
  deploymentsPath: string;
  envFile?: string | undefined;
  envBadLines?: readonly number[];
};

/** Runs every check; never throws for a check that fails (it becomes a finding). */
export async function runPreflight(options: PreflightOptions, deps: PreflightDeps = {}): Promise<Finding[]> {
  const findings: Finding[] = [];
  const add = (section: string, severity: Severity, text: string) => findings.push({ section, severity, text });
  const { env } = options;
  const groups = SETTING_GROUPS.filter((g) => options.groups.includes(g.id));

  // 1. the env file itself
  if (options.envFile) {
    const git = deps.gitStatusOf?.(options.envFile) ?? null;
    if (git === "tracked") add("env file", "block", `${options.envFile} is tracked by git: remove it from the index (git rm --cached) and rotate every key in it`);
    else if (git === "untracked") add("env file", "warn", `${options.envFile} is not git-ignored`);
    else if (git === "ignored") add("env file", "ok", `${options.envFile} is git-ignored`);
    const mode = deps.modeOf?.(options.envFile) ?? null;
    if (mode !== null && (mode & 0o077) !== 0) add("env file", "warn", `${options.envFile} is readable by other users (chmod 600)`);
    if (options.envBadLines?.length) add("env file", "warn", `lines not of the form NAME=value: ${options.envBadLines.join(", ")}`);
  }

  // 2. the network guard (the guarded local mode of docs/rehearsal.md: every address on this machine, chain 298)
  let local: LocalNetwork | null = null;
  try {
    local = localRehearsal(env);
  } catch (error) {
    add("network", "block", error instanceof NetworkRefused ? error.message : "the local rehearsal settings are malformed");
  }
  const network = setting(env, "HEDERA_NETWORK");
  if (local === null && network !== undefined && network !== "testnet") add("network", "block", "HEDERA_NETWORK is not testnet: these scripts run on Hedera testnet only");
  let mirrorUrl: string = HEDERA_TESTNET.mirrorNodeUrl;
  if (local !== null) {
    mirrorUrl = local.mirrorNodeUrl;
    add("network", "info", `LOCAL Hedera network (guarded rehearsal mode, docs/rehearsal.md): relay and mirror node on this machine, chain id ${HEDERA_LOCAL_CHAIN_ID} expected; never for testnet`);
  } else {
    const raw = setting(env, "MIRROR_NODE_URL") ?? setting(env, "HEDERA_MIRROR_NODE_URL");
    if (raw !== undefined) {
      try {
        const url = new URL(raw);
        if (url.protocol !== "https:" || /mainnet/i.test(url.hostname)) add("network", "block", "MIRROR_NODE_URL is not an https testnet mirror node");
        else mirrorUrl = raw.replace(/\/+$/, "");
      } catch {
        add("network", "block", "MIRROR_NODE_URL is not a URL");
      }
    }
    if (setting(env, "MIRROR_NODE_URL") && setting(env, "HEDERA_MIRROR_NODE_URL") && setting(env, "MIRROR_NODE_URL") !== setting(env, "HEDERA_MIRROR_NODE_URL")) add("network", "warn", "MIRROR_NODE_URL and HEDERA_MIRROR_NODE_URL differ (every script, record-deployment.mjs included, reads the first; the second is an old name: empty it)");
  }

  // 3. every setting: names and "set" / "missing" only (and the form of the keys forge reads)
  for (const g of groups) {
    for (const name of g.required) add(`settings: ${g.label}`, setting(env, name) ? "ok" : "block", `${name} ${setting(env, name) ? "set" : "missing"}`);
    for (const name of g.optional) add(`settings: ${g.label}`, setting(env, name) ? "ok" : "info", `${name} ${setting(env, name) ? "set" : "not set (optional)"}`);
    for (const name of FORGE_KEY_NAMES) {
      if (![...g.required, ...g.optional].includes(name)) continue;
      if (/^[0-9a-fA-F]{64}$/.test(setting(env, name) ?? "")) add(`settings: ${g.label}`, "block", `${name} has no 0x prefix: write it 0x followed by its 64 hex digits (forge's vm.envUint, in deploy.sh and AllowImage, refuses it without)`);
    }
  }

  // 4. relays: chain id 296 (the keyed backup is named "backup relay", never by its URL)
  const relays: Array<{ name: string; url: string | undefined; required: boolean }> = [
    { name: "HEDERA_JSON_RPC_URL", url: setting(env, "HEDERA_JSON_RPC_URL"), required: true },
    { name: "HEDERA_JSON_RPC_BACKUP_URL", url: setting(env, "HEDERA_JSON_RPC_BACKUP_URL"), required: false },
    { name: "HEDERA_JSON_RPC_LAST_RESORT_URL", url: setting(env, "HEDERA_JSON_RPC_LAST_RESORT_URL") ?? HEDERA_TESTNET.thirdwebUrl, required: false },
  ];
  if (groups.some((g) => g.id === "network") && local !== null) {
    // the local relay only: the backup and last-resort relays are remote by nature, never asked in this mode
    try {
      const chainId = await createJsonRpcClient({ relays: [{ url: local.jsonRpcUrl, label: "local relay" }], ...(deps.fetch ? { fetch: deps.fetch } : {}) }).chainId();
      add("relays", chainId === HEDERA_LOCAL_CHAIN_ID ? "ok" : "block", `HEDERA_JSON_RPC_URL: chain id ${chainId}${chainId === HEDERA_LOCAL_CHAIN_ID ? " (the local network)" : `, not the local network (${HEDERA_LOCAL_CHAIN_ID})`}`);
    } catch {
      add("relays", "block", "HEDERA_JSON_RPC_URL: no answer");
    }
    add("relays", "info", "HEDERA_JSON_RPC_BACKUP_URL and HEDERA_JSON_RPC_LAST_RESORT_URL: not asked in the local mode");
  } else if (groups.some((g) => g.id === "network")) {
    for (const relay of relays) {
      if (!relay.url) continue;
      try {
        const rpc = createJsonRpcClient({ relays: [{ url: relay.url, label: relay.name }], ...(deps.fetch ? { fetch: deps.fetch } : {}) });
        const chainId = await rpc.chainId();
        add("relays", chainId === 296 ? "ok" : "block", `${relay.name}: chain id ${chainId}${chainId === 296 ? " (Hedera testnet)" : ", not Hedera testnet (296)"}`);
      } catch {
        add("relays", relay.required ? "block" : "warn", `${relay.name}: no answer`);
      }
    }
  }

  // 5. the mirror node answers, and it is testnet: Circle USDC 0.0.429274 is "USDC" there (locally: the stand-in)
  const mirror = createMirrorNodeClient({ baseUrl: mirrorUrl, ...(deps.fetch ? { fetch: deps.fetch } : {}) });
  let mirrorUp = false;
  const usdcTokenId = usdcTokenIdOf(env, options.deploymentsPath);
  if (usdcTokenId === null) add("mirror node", "block", "local mode: no Circle USDC stand-in known (REHEARSAL_EXTERNAL_FILE, or the local deployments file)");
  else {
    try {
      const json = await mirror.getJson(`/api/v1/tokens/${usdcTokenId}`);
      const token = json === null ? null : TokenInfoSchema.safeParse(json);
      if (token && token.success && token.data.symbol === "USDC" && Number(token.data.decimals) === 6) {
        mirrorUp = true;
        add("mirror node", "ok", `answers; ${usdcTokenId} is USDC with 6 decimals (${local !== null ? "the local stand-in" : "Hedera testnet"})`);
      } else add("mirror node", "block", `answers, but ${usdcTokenId} is not Circle USDC there: not the ${local !== null ? "local" : "testnet"} mirror node?`);
    } catch {
      add("mirror node", "block", "no answer");
    }
  }

  // 6. accounts: exist, key matches, balances, Circle USDC association
  for (const g of groups) {
    for (const spec of g.accounts) {
      const section = `accounts`;
      const id = setting(env, spec.idName);
      if (!id) continue; // already reported as missing
      if (!isEntityId(id)) {
        add(section, "block", `${spec.label} (${spec.idName}): not a 0.0.x account id`);
        continue;
      }
      if (!mirrorUp) {
        add(section, "info", `${spec.label} (${spec.idName}): not checked (mirror node down)`);
        continue;
      }
      await checkAccount(mirror, env, spec, usdcTokenId as string, local !== null ? "the local network" : "Hedera testnet", (sev, text) => add(section, sev, `${spec.label} (${spec.idName}): ${text}`));
    }
  }

  // 7. the deployments file
  try {
    const { deployments } = readDeployments(options.deploymentsPath, local !== null ? env : {});
    add("deployments", "ok", `${options.deploymentsPath} fits the shared format, chain id ${local !== null ? HEDERA_LOCAL_CHAIN_ID : 296}`);
    const diff = local !== null ? [] : externalDifferences(deployments);
    if (local !== null) add("deployments", "info", "the external block names the local stand-ins (not compared with testnet's constants)");
    if (diff.length) add("deployments", "block", `the external block differs from the fixed testnet constants: ${diff.join(", ")}`);
    for (const name of ["EnclaveRegistry", "SkillRegistry", "ReceiptVotes", "AgentVaultFactory"]) {
      const c = deployments.contracts[name];
      add("deployments", c && c.contractId ? "ok" : "info", `${name}: ${c ? (c.contractId ? "recorded with its 0.0.x id" : "recorded, no 0.0.x id yet (rerun record-deployment.mjs)") : "not deployed yet"}`);
    }
    for (const t of TOPIC_NAMES) add("deployments", deployments.topics[t] ? "ok" : "info", `topics.${t}: ${deployments.topics[t] ? "set" : "not created yet"}`);
  } catch (error) {
    if (error instanceof DeploymentsFileError && /not deployed yet/.test(error.message)) add("deployments", "info", `${options.deploymentsPath}: not deployed yet (fine before the contracts step)`);
    else if (error instanceof NetworkRefused || error instanceof DeploymentsFileError) add("deployments", "block", error.message);
    else add("deployments", "block", `${options.deploymentsPath}: cannot be read`);
  }
  return findings;
}

async function checkAccount(mirror: ReturnType<typeof createMirrorNodeClient>, env: Env, spec: AccountSpec, usdcTokenId: string, networkName: string, add: (s: Severity, text: string) => void): Promise<void> {
  const id = setting(env, spec.idName) as string;
  let account: z.infer<typeof MirrorAccountSchema> | null = null;
  try {
    const json = await mirror.getJson(`/api/v1/accounts/${id}?transactions=false`);
    if (json !== null) account = MirrorAccountSchema.parse(json);
  } catch {
    add("warn", "could not be read on the mirror node");
    return;
  }
  if (account === null || account.deleted) {
    add("block", account ? "deleted" : `does not exist on ${networkName}`);
    return;
  }
  const parts: string[] = ["exists"];
  let severity: Severity = "ok";
  const worse = (s: Severity) => {
    const rank = { ok: 0, info: 1, warn: 2, block: 3 } as const;
    if (rank[s] > rank[severity]) severity = s;
  };
  if (spec.keyName) {
    try {
      const key = readPrivateKey(env, spec.keyName);
      if (key) {
        const matches = account.key?._type === "ECDSA_SECP256K1" && account.key.key.toLowerCase() === key.publicKey;
        parts.push(matches ? `${spec.keyName} matches its key` : `${spec.keyName} does NOT match its key`);
        if (!matches) worse("block");
        else {
          // contracts see msg.sender = the EVM alias, or the long-zero address when there is none; every
          // script (publish-skill, addresses, the registries' roles) assumes the key's own address
          const evm = account.evm_address?.toLowerCase() ?? null;
          if (evm === null) {
            parts.push("EVM address not read");
            worse("warn");
          } else if (evm === key.evmAddress) parts.push("EVM address is its key's");
          else {
            parts.push("EVM address is NOT its key's (no EVM alias: contracts would see its long-zero address; create the account with an EVM alias, from the key)");
            worse("block");
          }
        }
      }
    } catch (error) {
      parts.push(error instanceof KeyError ? `${spec.keyName} cannot be read as an ECDSA key` : `${spec.keyName} cannot be read`);
      worse("block");
    }
  }
  const tinybars = account.balance?.balance ?? 0n;
  parts.push(`${formatHbar(tinybars)} HBAR`);
  if (tinybars < spec.minTinybars) {
    parts.push(`below ${formatHbar(spec.minTinybars)} HBAR needed`);
    worse("block");
  }
  let usdc: bigint | null = null;
  try {
    const json = await mirror.getJson(`/api/v1/accounts/${id}/tokens?token.id=${usdcTokenId}&limit=1`);
    const rel = json === null ? null : TokenRelationsSchema.parse(json).tokens.find((t) => t.token_id === usdcTokenId);
    usdc = rel ? rel.balance : null;
  } catch {
    parts.push("USDC association not read");
    worse("warn");
  }
  if (usdc !== null) {
    parts.push(`${formatUsdc(usdc)} USDC (associated)`);
    if (usdc < spec.minUsdc) {
      parts.push(`below ${formatUsdc(spec.minUsdc)} USDC wanted`);
      worse("warn");
    }
  } else {
    const slots = account.max_automatic_token_associations ?? 0;
    if (spec.usdcAssociated) {
      if (slots === -1 || slots > 0) {
        parts.push("not associated with Circle USDC (a free auto-association slot may take it; associate it to be sure)");
        worse("warn");
      } else {
        parts.push("NOT associated with Circle USDC (a split or a grant to it is refused)");
        worse("block");
      }
    } else parts.push("not associated with Circle USDC");
    if (spec.minUsdc > 0n) {
      parts.push(`no USDC (${formatUsdc(spec.minUsdc)} wanted)`);
      worse("warn");
    }
  }
  add(severity, parts.join(", "));
}

/** The lines to print, grouped by section, and the exit code. */
export function renderFindings(findings: readonly Finding[]): { lines: string[]; blockers: number; warnings: number } {
  const lines: string[] = [];
  const tag = { ok: "ok   ", info: "info ", warn: "WARN ", block: "BLOCK" } as const;
  let section = "";
  for (const f of findings) {
    if (f.section !== section) {
      section = f.section;
      lines.push(`${section}`);
    }
    lines.push(`  ${tag[f.severity]} ${f.text}`);
  }
  const blockers = findings.filter((f) => f.severity === "block").length;
  const warnings = findings.filter((f) => f.severity === "warn").length;
  lines.push(`preflight: ${blockers} blocker(s), ${warnings} warning(s)${blockers ? ": fix the BLOCK lines before deploying" : ""}`);
  return { lines, blockers, warnings };
}
