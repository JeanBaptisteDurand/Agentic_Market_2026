/**
 * `node ops/rehearsal/src/run.ts runbook-env` (docs/rehearsal.md § 7): prepares a THROWAWAY clone so a
 * person can follow docs/runbook-testnet.md command by command on the local network.
 *
 * - the stand-ins of what a local network lacks (Circle USDC, SaucerSwap USDC, WHBAR, the SaucerSwap routers
 *   and quoter, the Chainlink and Supra feeds, the ERC-8004 registries), as `run.ts setup` creates them;
 * - three more local accounts with an EVM alias (the faucet, the demo runner, the HOL listing account), funded;
 * - `<clone>/.env`, written from `.env.example` line by line: every name keeps its comment, the network
 *   settings become the local ones, the account settings get the local network's PUBLIC development
 *   accounts (the keys of `hedera-local`, never the team's), and a block at the end carries what only the
 *   local mode needs (`HEDERA_LOCAL_REHEARSAL`, the stand-ins for `deploy.sh`).
 *
 * Guards: the local network must answer 298; the checkout must be under the system's temporary folder (a
 * throwaway clone, never the team's checkout) and must have no `.env` yet (never overwritten). Prints names,
 * account ids and addresses only.
 */
import { existsSync, readFileSync, realpathSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AccountCreateTransaction, AccountId, Hbar, PrivateKey, TokenId, TransferTransaction } from "@hiero-ledger/sdk";
import { localAccounts, type LocalAccount, type Role } from "./accounts.ts";
import { EXTERNAL_FILE, LOCAL_DEPLOYMENTS, REHEARSAL_ENV, REPO_ROOT, requireLocalNetwork } from "./env.ts";
import { localClient } from "./hedera.ts";
import { record } from "./results.ts";
import type { LocalStandIns } from "./setup.ts";

/** Whether `dir` is inside the system's temporary folder (realpaths: /tmp is /private/tmp on macOS). */
export function isThrowawayCheckout(dir: string, temp = tmpdir()): boolean {
  const real = (p: string) => {
    try {
      return realpathSync(p).replace(/\/+$/, "");
    } catch {
      return p.replace(/\/+$/, "");
    }
  };
  const roots = new Set([real(temp), "/private/tmp", "/tmp"]);
  const target = real(dir);
  return [...roots].some((root) => target.startsWith(`${root}/`));
}

/** The settings a local `.env` gets: name → value (keys as the example says: 0x and 64 hex digits). */
export function localEnvValues(input: {
  accounts: Record<Role, LocalAccount>;
  extra: Record<"faucet" | "demoRunner" | "hol", LocalAccount>;
}): Record<string, string> {
  const { accounts: a, extra } = input;
  const key = (x: LocalAccount) => `0x${x.keyHex.replace(/^0x/i, "")}`;
  return {
    HEDERA_NETWORK: "local",
    HEDERA_JSON_RPC_URL: REHEARSAL_ENV.HEDERA_JSON_RPC_URL,
    HEDERA_JSON_RPC_BACKUP_URL: "",
    HEDERA_JSON_RPC_LAST_RESORT_URL: REHEARSAL_ENV.HEDERA_JSON_RPC_URL,
    MIRROR_NODE_URL: REHEARSAL_ENV.MIRROR_NODE_URL,
    HEDERA_MIRROR_NODE_URL: REHEARSAL_ENV.MIRROR_NODE_URL,
    PLATFORM_ACCOUNT_ID: a.platform.accountId,
    PLATFORM_PRIVATE_KEY: key(a.platform),
    VAULT_DEPLOYER_ACCOUNT_ID: a.spare.accountId,
    VAULT_DEPLOYER_PRIVATE_KEY: key(a.spare),
    OPERATOR_ID: a.operator.accountId,
    OPERATOR_KEY: key(a.operator),
    VERIFIER_KEY: key(a.machineVerifier),
    VERIFIER_ACCOUNT_ID: a.skillVerifier.accountId,
    VERIFIER_PRIVATE_KEY: key(a.skillVerifier),
    SKILL_CREATOR_ACCOUNT_ID: a.creator.accountId,
    SKILL_CREATOR_PRIVATE_KEY: key(a.creator),
    API_DEMO_OWNER: a.owner.accountId,
    FAUCET_ACCOUNT_ID: extra.faucet.accountId,
    FAUCET_PRIVATE_KEY: key(extra.faucet),
    DEMO_RUNNER_ACCOUNT_ID: extra.demoRunner.accountId,
    DEMO_RUNNER_PRIVATE_KEY: key(extra.demoRunner),
    HOL_ACCOUNT_ID: extra.hol.accountId,
    HOL_PRIVATE_KEY: key(extra.hol),
  };
}

/** `.env.example` with the given values: same lines, same comments; names absent from the example are refused. */
export function fillEnvExample(example: string, values: Record<string, string>, localBlock: Record<string, string>): string {
  const seen = new Set<string>();
  const lines = example.split("\n").map((line) => {
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!m || !(m[1]! in values)) return line;
    seen.add(m[1]!);
    return `${m[1]}=${values[m[1]!]}`;
  });
  const missing = Object.keys(values).filter((n) => !seen.has(n));
  if (missing.length) throw new Error(`.env.example has no line for ${missing.join(", ")}`);
  const block = ["", "# --- Local rehearsal only (docs/rehearsal.md § 7), never in a testnet .env ---", ...Object.entries(localBlock).map(([k, v]) => `${k}=${v}`), ""];
  return `${lines.join("\n").replace(/\n+$/, "")}\n${block.join("\n")}`;
}

async function createAliasAccount(payer: LocalAccount, role: string, hbar: number): Promise<LocalAccount> {
  const key = PrivateKey.generateECDSA();
  const client = localClient(payer.accountId, payer.key);
  try {
    const response = await new AccountCreateTransaction().setECDSAKeyWithAlias(key).setInitialBalance(new Hbar(hbar)).setMaxAutomaticTokenAssociations(-1).execute(client);
    const receipt = await response.getReceipt(client);
    const accountId = (receipt.accountId as AccountId).toString();
    return { role, accountId, evmAddress: `0x${key.publicKey.toEvmAddress().toLowerCase()}`, key, keyHex: `0x${key.toStringRaw()}` };
  } finally {
    client.close();
  }
}

async function sendUsdc(from: LocalAccount, tokenId: string, to: string, amount: number): Promise<void> {
  const client = localClient(from.accountId, from.key);
  try {
    const response = await new TransferTransaction().addTokenTransfer(TokenId.fromString(tokenId), AccountId.fromString(from.accountId), -amount).addTokenTransfer(TokenId.fromString(tokenId), AccountId.fromString(to), amount).execute(client);
    await response.getReceipt(client);
  } finally {
    client.close();
  }
}

/**
 * The `.env` path runbook-env may write, checked BEFORE anything is created on the network: refuses a checkout
 * outside the system's temporary folder and an existing `.env` (never overwritten).
 */
export function runbookEnvPath(repoRoot: string, temp = tmpdir()): string {
  if (!isThrowawayCheckout(repoRoot, temp)) throw new Error(`runbook-env writes a .env with the local network's development keys: run it only in a throwaway clone under the system's temporary folder (this checkout is ${repoRoot})`);
  const envPath = join(repoRoot, ".env");
  if (existsSync(envPath)) throw new Error(`${envPath} exists: never overwritten (remove it yourself if it is this rehearsal's)`);
  return envPath;
}

/** Writes the local `.env` with mode 0600; `wx`: fails if the file appeared since the check (never overwritten). */
export function writeLocalEnv(envPath: string, text: string): void {
  writeFileSync(envPath, text, { mode: 0o600, flag: "wx" });
  chmodSync(envPath, 0o600);
}

export async function runRunbookEnv(): Promise<void> {
  const envPath = runbookEnvPath(REPO_ROOT);
  await requireLocalNetwork();
  const accounts = await localAccounts(REHEARSAL_ENV.MIRROR_NODE_URL);
  const { setupStandIns } = await import("./setup.ts");
  const standIns: LocalStandIns = await setupStandIns(accounts);
  const { seedPriceHistory } = await import("./fleet.ts");
  await seedPriceHistory({ accounts, standIns });
  const extra = {
    faucet: await createAliasAccount(accounts.treasury, "faucet", 200),
    demoRunner: await createAliasAccount(accounts.treasury, "demoRunner", 20),
    hol: await createAliasAccount(accounts.treasury, "hol", 50),
  };
  await sendUsdc(accounts.treasury, standIns.tokens.usdc.tokenId, extra.faucet.accountId, 50_000_000);
  await sendUsdc(accounts.treasury, standIns.tokens.usdc.tokenId, extra.demoRunner.accountId, 2_000_000);
  // the platform and the creator receive the split: give them a USDC relation as associate-usdc would
  for (const role of ["platform", "creator", "machineVerifier", "skillVerifier"] as const) await sendUsdc(accounts.treasury, standIns.tokens.usdc.tokenId, accounts[role].accountId, 1_000_000);
  record({ flow: "runbook", step: "runbook-env: three more local accounts with an EVM alias (faucet, demo runner, HOL), funded", ok: true, readback: Object.values(extra).map((a) => `${a.role}=${a.accountId}`).join(" ") });

  const example = readFileSync(`${REPO_ROOT}.env.example`, "utf8");
  const text = fillEnvExample(example, localEnvValues({ accounts, extra }), {
    HEDERA_LOCAL_REHEARSAL: "1",
    // what deploy.sh needs only in the local mode (the testnet registries and tokens exist on testnet)
    REHEARSAL_EXTERNAL_FILE: EXTERNAL_FILE,
    REHEARSAL_ERC8004_IDENTITY: standIns.identity,
    REHEARSAL_ERC8004_VALIDATION: standIns.validation,
  });
  writeLocalEnv(envPath, text);
  process.stdout.write(`wrote ${envPath} (0600): the local network's development accounts, the local mode on; stand-ins in ${EXTERNAL_FILE}\n`);
  process.stdout.write(`local stand-ins: Circle USDC ${standIns.tokens.usdc.tokenId}, SaucerSwap USDC ${standIns.tokens.saucerUsdc.tokenId}, WHBAR ${standIns.tokens.whbar.tokenId}\n`);
  process.stdout.write(`demo owner (public id): ${accounts.owner.accountId}; its key stays in the tool's configuration (wallet import-owner reads it from a file you write)\n`);
}

/**
 * `run.ts runbook-deployments`: the local stand-in of "commit deployments/hedera-testnet.json on main" (runbook
 * steps 2 and 3). The product's readers (admit.ts, the verifier, the CLI, the indexer, well-known, the fleet host
 * image) read `deployments/hedera-testnet.json` with the shared schema, whose network literals are testnet's; this
 * writes there a copy of the local file (`ops/rehearsal/out/hedera-local.json`) with those literals, as the harness
 * does for its indexer (§ 4). Only in a throwaway clone (never committed: the clone is removed at the end).
 */
export function runRunbookDeployments(): void {
  const target = writeRunbookDeployments(REPO_ROOT, LOCAL_DEPLOYMENTS);
  process.stdout.write(`wrote ${target}: the local deployments with the schema's testnet literals (throwaway clone only; never commit it)\n`);
}

/** The checks and the write of runbook-deployments: refuses outside a throwaway clone and a source that is not hedera-local/298. */
export function writeRunbookDeployments(repoRoot: string, localFile: string, temp = tmpdir()): string {
  if (!isThrowawayCheckout(repoRoot, temp)) throw new Error(`runbook-deployments writes local addresses into deployments/hedera-testnet.json: only in a throwaway clone under the system's temporary folder (this checkout is ${repoRoot})`);
  const local = JSON.parse(readFileSync(localFile, "utf8")) as Record<string, unknown>;
  if (local["network"] !== "hedera-local" || local["chainId"] !== 298) throw new Error(`${localFile} is not the local network's file`);
  const target = join(repoRoot, "deployments", "hedera-testnet.json");
  writeFileSync(target, `${JSON.stringify({ ...local, network: "hedera-testnet", chainId: 296 }, null, 2)}\n`);
  return target;
}
