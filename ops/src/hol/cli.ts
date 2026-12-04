/**
 * `node ops/scripts/register-hol.ts [--dry-run] --site https://<domain> [--api <url> | --public-data <file>]
 *    [--skill <id>]… [--data-seller] [--gateway] [--agent <owner 0.0.x>/<name>]…
 *    [--machine <key>=<https url>]… [--agent-id <key>=<n>]…
 *    [--deployments <file>] [--record <file>] [--dotenv <file>]`
 *
 * Lists our sealed services and online agents in Hashgraph Online's directory (HCS-10 registry,
 * HCS-11 profiles, HCS-14 ids): spec S5 § 5, S6 § 4 bis, ops/src/hol/README.md. Hedera testnet
 * only (the ops guards; no local mode). `--dry-run` prints the exact profiles, topic memos and
 * messages and sends nothing (no key needed). The ids go to `deployments/hol-hedera-testnet.json`.
 *
 * Settings: `HOL_ACCOUNT_ID`, `HOL_PRIVATE_KEY` (a key of its own: refused when it is the same key
 * as any other key setting, in any written form: compared by public key), optional
 * `HOL_REGISTRY_URL` (https; default the SDK's registry), `MIRROR_NODE_URL` (the registry topic's
 * custom fees and the profile read-back), `HEDERA_JSON_RPC_URL` (the ERC-8004 identity read).
 *
 * Before a real run, each listed machine's ERC-8004 id is read on chain (read-only): its
 * `agentWallet` must be the machine's address, or nothing is sent (the profile would publish a
 * false identity link). The dry run reads it too and says what it found.
 * Exit: 0 done (or a complete plan), 1 refused or a step failed, 2 bad usage.
 */
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { PrivateKey, PublicKey } from "@hiero-ledger/sdk";
import { HEDERA_TESTNET, HEDERA_TESTNET_EXTERNAL, createJsonRpcClient, isEntityId, payToReadsFromChain, publicMachineUrl, requireContract } from "@am/sdk";
import { DEFAULT_DEPLOYMENTS_FILE, readDeployments } from "../deploymentsFile.ts";
import { Redactor, assertTestnet, isSecretName, loadEnv, mirrorNodeUrl, redactingPrinter, setting, type Env } from "../env.ts";
import { readAccountId, readPrivateKey, type LoadedKey } from "../keys.ts";
import { hieroHolChain, type HolChain } from "./hedera.ts";
import { describeListing, runListing, type HolContext } from "./listing.ts";
import type { Listing } from "./profiles.ts";
import { buildListings, fetchPublicData, readPublicDataFile, type Overrides, type PublicData, type Selection } from "./publicData.ts";
import { DEFAULT_HOL_RECORD_FILE, readHolRecord, writeHolListing } from "./record.ts";
import { holRegistryUrl, httpHolRegistry, mirrorTopicCustomFees, type HolRegistry, type TopicFeeReader } from "./registry.ts";
import { HOL_SDK, mirrorProfileReader, type ProfileReader } from "./standards.ts";

export type CliIo = { env?: Env; out?: (text: string) => void; err?: (text: string) => void };
export type RegisterHolDeps = {
  chain?: (holAccount: string) => HolChain;
  registry?: HolRegistry;
  readProfile?: ProfileReader;
  /** The registry topic's custom fees (default: the mirror node). */
  topicFees?: TopicFeeReader;
  /** ERC-8004 `getAgentWallet(agentId)` (default: an eth_call through the relay); null when unset. */
  agentWallet?: (agentId: bigint) => Promise<string | null>;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  attempts?: { resolve?: number; confirm?: number; delayMs?: number };
  now?: () => Date;
};

const USAGE = "usage: register-hol [--dry-run] --site https://<domain> [--api <url> | --public-data <file>] [--skill <id>]... [--data-seller] [--gateway] [--agent <0.0.owner>/<name>]... [--machine <key>=<url>]... [--agent-id <key>=<n>]... [--deployments <file>] [--record <file>] [--dotenv <file>]\n";

/** `key=value` pairs of a repeated option. */
function pairs(values: string[] | undefined, what: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const v of values ?? []) {
    const at = v.indexOf("=");
    if (at <= 0) throw new UsageError(`--${what} takes <key>=<value>`);
    out[v.slice(0, at)] = v.slice(at + 1);
  }
  return out;
}

class UsageError extends Error {}

/** The public key (compressed, hex) of a key setting, read as a private key or as a public key; null when it is neither. */
function publicKeyOf(raw: string): string | null {
  const bare = raw.trim().replace(/^0x/i, "");
  try {
    return PrivateKey.fromStringECDSA(bare).publicKey.toStringRaw().toLowerCase();
  } catch {
    // not an ECDSA private key (hex or DER): maybe a public key
  }
  try {
    return PublicKey.fromStringECDSA(bare).toStringRaw().toLowerCase();
  } catch {
    return null;
  }
}

/** The HOL key must be a key of its own: no other key setting is the same key, in any form (hex, DER, public key). */
function sameKeyAs(env: Env, holRaw: string, holKey: LoadedKey): string | null {
  const norm = (v: string) => v.trim().replace(/^0x/i, "").toLowerCase();
  for (const [name, value] of Object.entries(env)) {
    if (name === "HOL_PRIVATE_KEY" || !value || !isSecretName(name) || !/KEY$/.test(name)) continue;
    if (norm(value) === norm(holRaw) || publicKeyOf(value) === holKey.publicKey) return name;
  }
  return null;
}

/** Relays for the read-only identity check: the configured one, then the public ones (no key). */
function identityReader(env: Env, enclaveRegistry: string, fetchFn?: RegisterHolDeps["fetch"]): (agentId: bigint) => Promise<string | null> {
  const relays = [{ url: setting(env, "HEDERA_JSON_RPC_URL") ?? HEDERA_TESTNET.hashioUrl, label: "primary relay" }, { url: HEDERA_TESTNET.thirdwebUrl, label: "last-resort relay" }];
  const reads = payToReadsFromChain({ rpc: createJsonRpcClient({ relays, ...(fetchFn ? { fetch: fetchFn } : {}) }), mirror: { getEvmAddress: async () => null }, enclaveRegistry, identityRegistry: HEDERA_TESTNET_EXTERNAL.erc8004.identity });
  return (agentId) => reads.agentWalletOf(agentId);
}

/** Each listed machine's ERC-8004 agentWallet must be its address: the mismatches, and the ids that could not be read. */
async function checkIdentities(listings: readonly Listing[], walletOf: (agentId: bigint) => Promise<string | null>): Promise<{ mismatches: string[]; unread: string[] }> {
  const mismatches: string[] = [];
  const unread: string[] = [];
  for (const l of listings) {
    if (l.kind === "agent") continue;
    let wallet: string | null;
    try {
      wallet = await walletOf(BigInt(l.erc8004AgentId));
    } catch {
      unread.push(`${l.key}: ERC-8004 agent ${l.erc8004AgentId} could not be read`);
      continue;
    }
    if (wallet === null || wallet.toLowerCase() !== l.machine.address.toLowerCase()) {
      mismatches.push(`${l.key}: ERC-8004 agent ${l.erc8004AgentId} has agentWallet ${wallet ?? "none"}, not the machine ${l.machine.address} (check --agent-id or the indexer)`);
    }
  }
  return { mismatches, unread };
}

export async function registerHolCli(argv: string[], io: CliIo = {}, deps: RegisterHolDeps = {}): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      options: {
        "dry-run": { type: "boolean", default: false },
        site: { type: "string" },
        api: { type: "string" },
        "public-data": { type: "string" },
        skill: { type: "string", multiple: true },
        "data-seller": { type: "boolean", default: false },
        gateway: { type: "boolean", default: false },
        agent: { type: "string", multiple: true },
        machine: { type: "string", multiple: true },
        "agent-id": { type: "string", multiple: true },
        deployments: { type: "string" },
        record: { type: "string" },
        dotenv: { type: "string" },
      },
    }));
  } catch {
    (io.err ?? ((t) => process.stderr.write(t)))(USAGE);
    return 2;
  }
  const { env } = loadEnv({ envFile: values.dotenv, ...(io.env ? { shell: io.env } : {}) });
  const print = redactingPrinter(new Redactor(env), io.out, io.err);
  let selection: Selection;
  let overrides: Overrides;
  let site: string;
  try {
    const siteUrl = publicMachineUrl(values.site ?? null);
    if (siteUrl === null) throw new UsageError("--site must be our site's public https URL");
    site = siteUrl;
    const agents = (values.agent ?? []).map((a) => {
      const m = /^(0\.0\.\d+)\/([a-z][a-z0-9-]{0,31})$/.exec(a);
      if (!m || !isEntityId(m[1])) throw new UsageError("--agent takes <owner 0.0.x>/<name>");
      return { owner: m[1] as string, name: m[2] as string };
    });
    const skills = values.skill ?? [];
    if (skills.some((s) => !/^[a-z][a-z0-9-]{0,39}$/.test(s))) throw new UsageError("--skill takes a skill id");
    selection = { skills, dataSeller: values["data-seller"], gateway: values.gateway, agents };
    if (skills.length + agents.length === 0 && !selection.dataSeller && !selection.gateway) throw new UsageError("name at least one listing: --skill video-cut, --data-seller, --gateway or --agent <owner>/<name>");
    if (values.api !== undefined && values["public-data"] !== undefined) throw new UsageError("--api and --public-data are exclusive");
    overrides = { machineUrls: pairs(values.machine, "machine"), agentIds: pairs(values["agent-id"], "agent-id") };
  } catch (error) {
    if (error instanceof UsageError) {
      print.error(`register-hol: ${error.message}`);
      return 2;
    }
    throw error;
  }

  try {
    // the testnet guard first: no local mode, no other network, a testnet deployments file
    assertTestnet(env);
    const path = values.deployments ?? DEFAULT_DEPLOYMENTS_FILE;
    const { raw, deployments } = readDeployments(path, env);
    assertTestnet(env, raw);
    const enclaveRegistry = requireContract(deployments, "EnclaveRegistry").address;
    const recordPath = values.record ?? join(dirname(path), DEFAULT_HOL_RECORD_FILE.split("/").pop() as string);
    const registryUrl = holRegistryUrl(env);

    const holAccount = readAccountId(env, "HOL_ACCOUNT_ID");
    const holKey = readPrivateKey(env, "HOL_PRIVATE_KEY");
    const missing = [...(holAccount ? [] : ["HOL_ACCOUNT_ID"]), ...(holKey ? [] : ["HOL_PRIVATE_KEY"])];
    const reused = holKey ? sameKeyAs(env, setting(env, "HOL_PRIVATE_KEY") as string, holKey) : null;
    if (reused) {
      print.error(`register-hol: refused: HOL_PRIVATE_KEY is the same key as ${reused}; the HOL listings need a key of their own (it signs what HOL's registry sends)`);
      return 1;
    }
    const record = readHolRecord(recordPath);
    if (record && holAccount && record.baseAccount !== holAccount) {
      print.error(`register-hol: refused: ${recordPath} was written for the HOL account ${record.baseAccount}, not ${holAccount}`);
      return 1;
    }

    const data: PublicData = values["public-data"] ? readPublicDataFile(values["public-data"]) : await fetchPublicData(values.api ?? site, selection, deps.fetch);
    const { listings, problems } = buildListings(data, selection, site, overrides);

    const ctx: HolContext = { holAccount: holAccount ?? "<HOL_ACCOUNT_ID>", holPublicKey: holKey?.publicKey ?? "<public key of HOL_PRIVATE_KEY>", enclaveRegistry, registryUrl };
    print.line(`Hedera testnet, deployments file ${path}, HOL record ${recordPath}`);
    print.line(`HOL: ${HOL_SDK.name}@${HOL_SDK.version} formats (vendored subset), registry ${registryUrl}, listings paid and signed by ${ctx.holAccount} (its own key; never a platform or machine key)`);
    for (const p of problems) print.line(`  not listed: ${p}`);
    // the ERC-8004 link the profiles publish: read on chain (read-only) before anything is sent
    const identity = await checkIdentities(listings, deps.agentWallet ?? identityReader(env, enclaveRegistry, deps.fetch));
    for (const m of identity.mismatches) print.line(`  identity mismatch: ${m}`);

    if (values["dry-run"]) {
      for (const u of identity.unread) print.line(`  identity not checked: ${u} (a real run reads it again and refuses unless it matches)`);
      for (const listing of listings) for (const line of await describeListing(listing, record?.listings[listing.key] ?? {}, ctx)) print.line(line);
      const complete = problems.length === 0 && missing.length === 0 && identity.mismatches.length === 0;
      if (missing.length > 0) print.line(`  missing for a real run: ${missing.join(", ")}`);
      print.line(complete ? "dry run: nothing sent; the plan is complete" : "dry run: nothing sent; the plan is INCOMPLETE (see above)");
      return complete ? 0 : 1;
    }
    if (problems.length > 0 || missing.length > 0 || identity.mismatches.length > 0 || identity.unread.length > 0 || !holAccount || !holKey) {
      print.error(`register-hol: refused: ${[...problems, ...missing.map((m) => `${m} is not set`), ...identity.mismatches, ...identity.unread].join("; ")} (run with --dry-run)`);
      return 1;
    }

    const chain = deps.chain ? deps.chain(holAccount) : hieroHolChain(holAccount, holKey);
    const registry = deps.registry ?? httpHolRegistry(registryUrl, deps.fetch);
    try {
      for (const listing of listings) {
        print.line(`listing ${listing.key}`);
        const start = readHolRecord(recordPath)?.listings[listing.key] ?? {};
        const done = await runListing(listing, start, ctx, {
          chain,
          registry,
          readProfile: deps.readProfile ?? mirrorProfileReader(mirrorNodeUrl(env), deps.fetch),
          topicFees: deps.topicFees ?? mirrorTopicCustomFees(mirrorNodeUrl(env), deps.fetch),
          record: (patch) => writeHolListing(recordPath, { sdk: `${HOL_SDK.name}@${HOL_SDK.version}`, registry: registryUrl, baseAccount: holAccount }, listing.key, patch, deps.now?.()).listings[listing.key] ?? {},
          onStep: (text) => print.line(text),
          ...(deps.attempts ? { attempts: deps.attempts } : {}),
        });
        print.line(`  ${listing.key}: listed: account ${done.account}, inbound ${done.inboundTopicId}, profile ${done.profileTopicId}, ${done.uaid}`);
      }
    } finally {
      chain.close();
    }
    print.line(`done: ${recordPath} has the HOL ids; commit it`);
    return 0;
  } catch (error) {
    print.error(`register-hol: ${error instanceof Error ? error.message : "failed"}`);
    return 1;
  }
}
