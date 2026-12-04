/**
 * Settings for the ops scripts: the `.env` file, the testnet guard, keys, and the redaction of
 * every output line.
 *
 * Rules (COMMON.md, security focus of the testnet lane):
 * - keys come from the environment only; they are never printed, logged or put in an error;
 * - every script refuses any network but Hedera testnet (chain id 296, `testnet`); only
 *   create-topics, publish-skill, associate-usdc (`assertNetwork`) and the read-only preflight also
 *   know the guarded local mode;
 * - what a script prints is safe to paste in a chat: `Redactor` replaces any value of the
 *   environment that could identify or unlock something before a line is written.
 */
import { readFileSync } from "node:fs";
import { HEDERA_TESTNET, HEDERA_TESTNET_CHAIN_ID } from "@am/sdk";
import { HEDERA_LOCAL_CHAIN_ID, HEDERA_LOCAL_NETWORK, localRehearsal } from "./localRehearsal.ts";

export type Env = Readonly<Record<string, string | undefined>>;

export class OpsError extends Error {
  override name = "OpsError";
}

/** The network guard refused to go on. */
export class NetworkRefused extends OpsError {
  override name = "NetworkRefused";
}

/**
 * Reads a `.env` file: `NAME=value` lines, `#` comments, an optional `export ` prefix, values
 * optionally in single or double quotes. No variable expansion. Never throws on a value, and never
 * puts a value in an error (a bad line is reported by its number only).
 */
export function parseDotEnv(text: string): { values: Map<string, string>; badLines: number[] } {
  const values = new Map<string, string>();
  const badLines: number[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? "").trim();
    if (line === "" || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) {
      badLines.push(i + 1);
      continue;
    }
    let value = match[2] ?? "";
    const quoted = /^(["'])(.*)\1$/.exec(value);
    if (quoted) value = quoted[2] ?? "";
    else value = value.replace(/\s+#.*$/, "").trim();
    values.set(match[1] as string, value);
  }
  return { values, badLines };
}

/** The environment of a script: `--dotenv` if given (the file wins over the shell), else the shell. */
export function loadEnv(options: { envFile?: string | undefined; shell?: Env } = {}): { env: Env; source: string; badLines: number[] } {
  const shell = options.shell ?? process.env;
  if (!options.envFile) return { env: shell, source: "the shell environment", badLines: [] };
  let text: string;
  try {
    text = readFileSync(options.envFile, "utf8");
  } catch {
    throw new OpsError(`cannot read the env file ${options.envFile} (copy .env.example to .env and fill it)`);
  }
  const { values, badLines } = parseDotEnv(text);
  return { env: { ...shell, ...Object.fromEntries(values) }, source: options.envFile, badLines };
}

/** A setting, trimmed; undefined when absent or empty. */
export function setting(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value ? value : undefined;
}

/** Names whose value is a secret (a key, a token, a keyed relay URL). */
export function isSecretName(name: string): boolean {
  return /(KEY|SECRET|TOKEN|PASSWORD|PASSPHRASE)/.test(name) || name === "HEDERA_JSON_RPC_BACKUP_URL";
}

/**
 * Replaces every secret value of the environment (a key, a token, a keyed relay URL: see
 * `isSecretName`), with or without its `0x` prefix and in any letter case, by `<NAME>`; `extra`
 * values too. A safety net: the scripts never format a secret in the first place.
 */
export class Redactor {
  readonly #pairs: Array<{ value: string; name: string }>;

  constructor(env: Env, extra: readonly string[] = []) {
    const pairs: Array<{ value: string; name: string }> = [];
    for (const [name, raw] of Object.entries(env)) {
      const value = raw?.trim();
      if (!value) continue;
      if (isSecretName(name)) {
        if (value.length >= 6) pairs.push({ value, name });
        // a hex key also appears without its 0x prefix, or with it
        const bare = value.replace(/^0x/i, "");
        if (bare !== value && bare.length >= 6) pairs.push({ value: bare, name });
        if (/^[0-9a-fA-F]{64}$/.test(value)) pairs.push({ value: `0x${value}`, name });
      }
    }
    for (const value of extra) if (value.length >= 6) pairs.push({ value, name: "redacted" });
    // the longest first, so a value inside another one never leaves a piece behind
    this.#pairs = pairs.sort((a, b) => b.value.length - a.value.length);
  }

  apply(text: string): string {
    let out = text;
    for (const { value, name } of this.#pairs) {
      if (!out.includes(value) && !out.toLowerCase().includes(value.toLowerCase())) continue;
      out = replaceAllCaseInsensitive(out, value, `<${name}>`);
    }
    return out;
  }
}

function replaceAllCaseInsensitive(text: string, needle: string, replacement: string): string {
  const lower = text.toLowerCase();
  const target = needle.toLowerCase();
  let out = "";
  let from = 0;
  for (;;) {
    const at = lower.indexOf(target, from);
    if (at < 0) break;
    out += text.slice(from, at) + replacement;
    from = at + needle.length;
  }
  return out + text.slice(from);
}

/** A printer that redacts every line it writes. */
export type Printer = { line(text?: string): void; error(text: string): void };

export function redactingPrinter(redactor: Redactor, out: (text: string) => void = (t) => process.stdout.write(t), err: (text: string) => void = (t) => process.stderr.write(t)): Printer {
  return {
    line: (text = "") => out(`${redactor.apply(text)}\n`),
    error: (text) => err(`${redactor.apply(text)}\n`),
  };
}

/**
 * The mirror node URL of the environment, refused when it is not a testnet one. In the guarded
 * local mode (`localRehearsal`), the local mirror node (http on 127.0.0.1) and nothing else.
 */
export function mirrorNodeUrl(env: Env): string {
  const local = localRehearsal(env);
  if (local !== null) return local.mirrorNodeUrl;
  const url = setting(env, "MIRROR_NODE_URL") ?? setting(env, "HEDERA_MIRROR_NODE_URL") ?? HEDERA_TESTNET.mirrorNodeUrl;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new NetworkRefused("the mirror node setting is not a URL");
  }
  if (parsed.protocol !== "https:") throw new NetworkRefused("the mirror node must be https");
  if (/mainnet/i.test(parsed.hostname)) throw new NetworkRefused("the mirror node setting points to mainnet: Hedera testnet only");
  return url.replace(/\/+$/, "");
}

/**
 * The testnet guard of the scripts that have NO local mode (register-hol…):
 * `HEDERA_NETWORK` is `testnet` (or unset), the mirror node is not a mainnet one, and the
 * deployments file (when read) is for chain 296. The guarded local mode is refused outright: such
 * a script signs with a testnet client, so turning the local mode on must never let it read local
 * state and then send to testnet (review of the rehearsal, 4/12).
 */
export function assertTestnet(env: Env, deployments?: { network?: unknown; chainId?: unknown }): void {
  if (localRehearsal(env) !== null) throw new NetworkRefused(`this script has no local mode: unset HEDERA_LOCAL_REHEARSAL (it runs on Hedera testnet only)`);
  const network = setting(env, "HEDERA_NETWORK");
  if (network !== undefined && network !== "testnet") throw new NetworkRefused(`HEDERA_NETWORK is "${network === "mainnet" || network === "previewnet" ? network : "something else"}": these scripts run on Hedera testnet only`);
  mirrorNodeUrl(env);
  if (deployments !== undefined) {
    if (deployments.chainId !== HEDERA_TESTNET_CHAIN_ID || deployments.network !== "hedera-testnet") {
      throw new NetworkRefused(`the deployments file is not for Hedera testnet (chain id ${HEDERA_TESTNET_CHAIN_ID})`);
    }
  }
}

/**
 * The guard of the scripts that know the guarded local mode (create-topics, publish-skill): Hedera
 * testnet as `assertTestnet`, or, only when `localRehearsal(env)` is on, a local deployments file
 * (chain 298, `hedera-local`), never the testnet one. The relay's chain id is checked separately
 * (`assertNetworkChainId`, `assertLocalNetworkLive`) before anything is sent.
 */
export function assertNetwork(env: Env, deployments?: { network?: unknown; chainId?: unknown }): void {
  if (localRehearsal(env) === null) return assertTestnet(env, deployments);
  if (deployments !== undefined && (deployments.chainId !== HEDERA_LOCAL_CHAIN_ID || deployments.network !== HEDERA_LOCAL_NETWORK)) {
    throw new NetworkRefused(`local rehearsal: the deployments file is not for the local network (${HEDERA_LOCAL_NETWORK}, chain id ${HEDERA_LOCAL_CHAIN_ID})`);
  }
}

/** Refuses a JSON-RPC relay that does not answer chain id 296. */
export function assertTestnetChainId(chainId: number): void {
  if (chainId !== HEDERA_TESTNET_CHAIN_ID) throw new NetworkRefused(`the relay answers chain id ${chainId}, not Hedera testnet (${HEDERA_TESTNET_CHAIN_ID})`);
}

/** The chain id check of the environment: 296 (testnet), or 298 only in the guarded local mode. */
export function assertNetworkChainId(env: Env, chainId: number): void {
  if (localRehearsal(env) === null) return assertTestnetChainId(chainId);
  if (chainId !== HEDERA_LOCAL_CHAIN_ID) throw new NetworkRefused(`local rehearsal: the relay answers chain id ${chainId}, not the local network (${HEDERA_LOCAL_CHAIN_ID})`);
}
