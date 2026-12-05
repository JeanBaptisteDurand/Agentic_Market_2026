/**
 * Runbook step 1 from one funded portal account: the platform account (`PLATFORM_ACCOUNT_ID`,
 * `PLATFORM_PRIVATE_KEY`, ECDSA with an EVM alias) pays for the other accounts of the step, each a
 * fresh ECDSA key created with its EVM alias, and every new id and key goes into the `.env`.
 *
 * Rules (security focus of the lane):
 * - Hedera testnet only (`assertTestnet`: the guarded local mode is refused; the client is always
 *   `Client.forTestnet()`);
 * - a value already set in the file is never replaced; a role whose settings are half set is left
 *   alone and named;
 * - the `.env` must be a regular file of this user with mode 0600 (never a symlink); every write is
 *   atomic (a 0600 temporary file in the same folder, then a rename) and keeps the mode;
 * - **a key reaches the disk before the account it controls is created** (then the id right after
 *   the creation): a failure at any point never loses a key whose account may exist. A run after a
 *   failure finds a key without its id, looks the account up on the mirror node by the key's EVM
 *   address, records it if it exists, and creates it otherwise;
 * - nothing but public facts is printed (role, account id, EVM address, HBAR, HashScan link): see
 *   `SafePrinter`, which also replaces any run of 64 hex digits as a last guard;
 * - the demo owner is associated at creation with the tokens it receives from contracts (Circle USDC,
 *   SaucerSwap's test USDC, WHBAR: `DEMO_OWNER_TOKENS`), paid by the platform and signed by its new
 *   key, **before** its id is written: on December 5, 2026, its automatic association slots were not
 *   used by a SaucerSwap swap's token transfer (`Safe token transfer failed!`). A failed association
 *   leaves the id empty and the key kept: the next run finds the account by its EVM address,
 *   associates what is missing (mirror node), then records it.
 */
import { closeSync, constants, fsyncSync, fstatSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeSync, chmodSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { PrivateKey } from "@hiero-ledger/sdk";
import { formatHbar, hashscanAccountUrl, hashscanTransactionUrl, HEDERA_TESTNET_EXTERNAL, isEntityId, WHBAR_TOKEN_ID } from "@am/sdk";
import { OpsError, Redactor, parseDotEnv, type Env } from "./env.ts";
import { SETTING_GROUPS } from "./preflight.ts";

const HBAR = 100_000_000n;

/** The demo owner's key file, next to the `.env` (git-ignored by `*.key`), read by `wallet import-owner`. */
export const DEMO_OWNER_KEY_FILE = "demo-owner.key";

/**
 * HBAR (ESTIMATED) added to each account's line of runbook step 1: its own first fees (the
 * association associate-usdc.ts makes it sign, ≈ 0.05 HBAR), so that preflight's line still holds.
 */
export const ACCOUNT_MARGIN_TINYBARS = 1n * HBAR;
/** HBAR (ESTIMATED) the platform pays per creation on top of the initial balance (an AccountCreate ≈ 0.05 $; measured ≈ 1 HBAR on December 5, 2026). */
export const CREATE_FEE_TINYBARS = 1n * HBAR;
/** HBAR (ESTIMATED) the platform pays per token association (≈ 0.05 $; measured ≈ 1.06 HBAR on December 5, 2026; about twice that for margin). */
export const ASSOCIATION_FEE_TINYBARS = 2n * HBAR;
/**
 * The tokens the demo owner receives from contracts, associated at its creation: Circle USDC
 * `0.0.429274` (the faucet, the vault's top-ups), SaucerSwap's test USDC `0.0.5449` (bought by a swap,
 * runbook step 12) and WHBAR `0.0.15058` (the swap's path).
 */
export const DEMO_OWNER_TOKENS: readonly string[] = [HEDERA_TESTNET_EXTERNAL.usdc.tokenId, HEDERA_TESTNET_EXTERNAL.saucerUsdc.tokenId, WHBAR_TOKEN_ID];
/** The highest initial balance `--hbar` accepts for one role (a typo guard). */
export const MAX_ROLE_TINYBARS = 1_000n * HBAR;
/**
 * Automatic association slots of the demo owner, for any other token it may be sent. They are not
 * enough for the three it needs (`DEMO_OWNER_TOKENS`, associated explicitly at creation): a
 * contract's token transfer did not use them on December 5, 2026. The other accounts get 0:
 * associate-usdc.ts associates Circle USDC explicitly with the ones that need it (preflight's list).
 */
export const DEMO_OWNER_AUTO_ASSOCIATIONS = 10;

export type RoleId = "vault-deployer" | "operator" | "machine-verifier" | "skill-verifier" | "creator" | "faucet" | "demo-runner" | "demo-owner";

export type Role = {
  id: RoleId;
  label: string;
  /** `account`: id and key in the `.env`; `key-only`: a key, no account; `owner`: public id in the `.env`, key in its own file. */
  kind: "account" | "key-only" | "owner";
  /** The setting of the account id (absent for `key-only`). */
  idName?: string;
  /** The setting of the key (absent for `owner`, whose key is in `DEMO_OWNER_KEY_FILE`). */
  keyName?: string;
  /** Initial balance (runbook step 1 table + `ACCOUNT_MARGIN_TINYBARS`); 0 for `key-only`. */
  tinybars: bigint;
  maxAutoAssociations: number;
  /** Tokens associated explicitly at creation, before the id is written (the demo owner's `DEMO_OWNER_TOKENS`). */
  associateTokens: readonly string[];
};

function minTinybarsOf(idName: string): bigint {
  for (const g of SETTING_GROUPS) for (const a of g.accounts) if (a.idName === idName) return a.minTinybars;
  throw new Error(`no preflight line for ${idName}`);
}

function accountRole(id: RoleId, label: string, idName: string, keyName: string): Role {
  return { id, label, kind: "account", idName, keyName, tinybars: minTinybarsOf(idName) + ACCOUNT_MARGIN_TINYBARS, maxAutoAssociations: 0, associateTokens: [] };
}

/** Runbook step 1's roles, in its table's order (the platform excepted: it pays). */
export const ACCOUNT_ROLES: readonly Role[] = [
  accountRole("vault-deployer", "vault deployer", "VAULT_DEPLOYER_ACCOUNT_ID", "VAULT_DEPLOYER_PRIVATE_KEY"),
  accountRole("operator", "machine operator", "OPERATOR_ID", "OPERATOR_KEY"),
  { id: "machine-verifier", label: "machine verifier", kind: "key-only", keyName: "VERIFIER_KEY", tinybars: 0n, maxAutoAssociations: 0, associateTokens: [] },
  accountRole("skill-verifier", "skill verifier", "VERIFIER_ACCOUNT_ID", "VERIFIER_PRIVATE_KEY"),
  accountRole("creator", "skill creator", "SKILL_CREATOR_ACCOUNT_ID", "SKILL_CREATOR_PRIVATE_KEY"),
  accountRole("faucet", "faucet", "FAUCET_ACCOUNT_ID", "FAUCET_PRIVATE_KEY"),
  accountRole("demo-runner", "demo runner", "DEMO_RUNNER_ACCOUNT_ID", "DEMO_RUNNER_PRIVATE_KEY"),
  {
    id: "demo-owner",
    label: "demo owner",
    kind: "owner",
    idName: "API_DEMO_OWNER",
    tinybars: minTinybarsOf("API_DEMO_OWNER") + ACCOUNT_MARGIN_TINYBARS,
    maxAutoAssociations: DEMO_OWNER_AUTO_ASSOCIATIONS,
    associateTokens: DEMO_OWNER_TOKENS,
  },
];

export const ROLE_IDS: readonly RoleId[] = ACCOUNT_ROLES.map((r) => r.id);

// ---------------------------------------------------------------------------------------------
// The `.env` file: guarded read, value edits, atomic 0600 write

export class EnvFileRefused extends OpsError {
  override name = "EnvFileRefused";
}

/** Opens without following a symlink and checks: a regular file of this user, mode 0600 (no group or other bit). */
function readGuarded(path: string, what: string): string {
  let fd: number;
  try {
    const st = lstatSync(path);
    if (st.isSymbolicLink()) throw new EnvFileRefused(`${what} ${path} is a symlink: refused (use the file itself)`);
  } catch (error) {
    if (error instanceof EnvFileRefused) throw error;
    throw new EnvFileRefused(`cannot read ${what} ${path}`);
  }
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw new EnvFileRefused(`cannot open ${what} ${path} (a symlink is refused)`);
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new EnvFileRefused(`${what} ${path} is not a regular file`);
    if ((st.mode & 0o077) !== 0) throw new EnvFileRefused(`${what} ${path} is readable or writable by other users: chmod 600 ${basename(path)} first`);
    const uid = process.getuid?.();
    if (uid !== undefined && st.uid !== uid) throw new EnvFileRefused(`${what} ${path} belongs to another user`);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

export function readEnvFile(path: string): string {
  return readGuarded(path, "the env file");
}

/**
 * The temporary file of an atomic write of `path`: `.env.tmp-<pid>-<hex>` in the same folder, whatever
 * the file's name. It holds a full copy of the keys until the rename, and a kill (Ctrl-C, power loss)
 * between its creation and the rename leaves it behind: the name is chosen so that the repository's
 * `.gitignore` (`.env.*`) and the root-context `.dockerignore` files (`**\/.env.*`) already exclude it.
 */
export function envTempPath(path: string): string {
  return join(dirname(path), `.env.tmp-${process.pid}-${randomBytes(6).toString("hex")}`);
}

/** Writes `text` over `path` atomically with mode 0600: a temporary file in the same folder, fsync, rename. */
export function writeEnvFileAtomic(path: string, text: string): void {
  // the target is checked again: still a regular file of this user, 0600, never a symlink
  readGuarded(path, "the env file");
  const tmp = envTempPath(path);
  let fd: number | null = null;
  try {
    fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    writeSync(fd, text);
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
  } catch (error) {
    if (fd !== null) closeSync(fd);
    try {
      unlinkSync(tmp);
    } catch {
      // already gone
    }
    if (error instanceof OpsError) throw error;
    throw new OpsError(`cannot write the env file ${path}`);
  }
}

/** Creates a new 0600 file (never replaces one, never follows a symlink) holding `text`. */
export function createSecretFile(path: string, text: string): void {
  let fd: number;
  try {
    fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  } catch {
    throw new OpsError(`cannot create ${path} (it must not exist yet)`);
  }
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  chmodSync(path, 0o600);
}

/** A file that does not exist (lstat: a dangling symlink exists). */
function absent(path: string): boolean {
  try {
    lstatSync(path);
    return false;
  } catch {
    return true;
  }
}

const SAFE_VALUE = /^(?:0x[0-9a-f]{64}|\d+\.\d+\.\d+)$/;

/**
 * Sets each `name` to `value` in a `.env` text: the line that wins (the last one of that name) is
 * replaced when its value is empty, keeping its `export ` prefix; a name with no line is appended.
 * Throws when a name already has a value (never replaced). Values are ids or `0x` keys only.
 */
export function setDotEnvValues(text: string, updates: ReadonlyArray<readonly [string, string]>): string {
  const lines = text.split("\n");
  for (const [name, value] of updates) {
    if (!SAFE_VALUE.test(value)) throw new OpsError(`${name}: refused value shape (an account id or a 0x key only)`);
    const lineRe = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`);
    let at = -1;
    for (let i = 0; i < lines.length; i++) if (lineRe.test(lines[i] as string)) at = i;
    if (at < 0) {
      if (lines.length > 0 && lines[lines.length - 1] === "") lines.splice(lines.length - 1, 0, `${name}=${value}`);
      else lines.push(`${name}=${value}`);
      continue;
    }
    const line = lines[at] as string;
    const cr = line.endsWith("\r") ? "\r" : "";
    if ((parseDotEnv(line).values.get(name) ?? "") !== "") throw new OpsError(`${name} is already set in the file: never replaced`);
    const exported = /^\s*export\s+/.test(line) ? "export " : "";
    lines[at] = `${exported}${name}=${value}${cr}`;
  }
  return lines.join("\n");
}

/** The file's own values (the shell never counts as "set" here: the file is what gets written). */
function fileValue(text: string, name: string): string | undefined {
  const v = parseDotEnv(text).values.get(name)?.trim();
  return v ? v : undefined;
}

// ---------------------------------------------------------------------------------------------
// Printing: public facts only

/** Redacts every secret of the environment and every generated key, then any run of 64 hex digits. */
export class SafePrinter {
  #redactor: Redactor;
  readonly #env: Env;
  readonly #secrets: string[] = [];
  readonly #out: (text: string) => void;
  readonly #err: (text: string) => void;

  constructor(env: Env, out: (text: string) => void, err: (text: string) => void) {
    this.#env = env;
    this.#redactor = new Redactor(env);
    this.#out = out;
    this.#err = err;
  }

  addSecret(hex: string): void {
    this.#secrets.push(hex, hex.replace(/^0x/i, ""));
    this.#redactor = new Redactor(this.#env, this.#secrets);
  }

  #safe(text: string): string {
    return this.#redactor.apply(text).replace(/[0-9a-fA-F]{64,}/g, "<redacted>");
  }

  line(text = ""): void {
    this.#out(`${this.#safe(text)}\n`);
  }

  error(text: string): void {
    this.#err(`${this.#safe(text)}\n`);
  }
}

// ---------------------------------------------------------------------------------------------
// The network edges (a fake in the tests)

/** An account as the mirror node shows it. */
export type LedgerAccount = {
  accountId: string;
  deleted: boolean;
  /** Compressed secp256k1 public key, lowercase hex without 0x; null when not an ECDSA key. */
  ecdsaPublicKey: string | null;
  evmAddress: string | null;
  balanceTinybars: bigint;
};

export type AccountCreator = {
  /** Creates the account of `key` with its EVM alias, paid by the platform; signed by the platform and `key`. */
  create(input: { key: PrivateKey; initialTinybars: bigint; maxAutoAssociations: number }): Promise<{ accountId: string; txId: string }>;
  /** Associates `tokenIds` with the account of `key`, paid by the platform; signed by the platform and `key`. */
  associate(input: { accountId: string; key: PrivateKey; tokenIds: readonly string[] }): Promise<{ txId: string }>;
  close(): void;
};

export type AccountsDeps = {
  /** Mirror node read by `0.0.x` or EVM address; null when absent. */
  lookup: (idOrEvmAddress: string) => Promise<LedgerAccount | null>;
  /** The tokens associated with an account (mirror node), read when an earlier run's account is found. */
  tokensOf: (accountId: string) => Promise<ReadonlySet<string>>;
  /** Built only when something is sent (it needs the platform key). */
  creator: () => AccountCreator;
};

// ---------------------------------------------------------------------------------------------
// The plan

export type PlanItem =
  | { role: Role; action: "keep"; note: string }
  | { role: Role; action: "incomplete"; note: string }
  | { role: Role; action: "create"; tinybars: bigint }
  /** A key is already written and the id is empty: an earlier run stopped, or a key without its id. */
  | { role: Role; action: "resume"; tinybars: bigint }
  | { role: Role; action: "new-key" };

export type Plan = {
  items: PlanItem[];
  totalTinybars: bigint;
  creations: number;
  /** Token associations the run may pay (the created or resumed roles' `associateTokens`). */
  associations: number;
  incomplete: number;
};

/** What each role needs, from the file's own values (and the demo owner's key file). */
export function planAccounts(text: string, ownerKeyPath: string, hbar: Partial<Record<RoleId, bigint>> = {}): Plan {
  const items: PlanItem[] = [];
  for (const role of ACCOUNT_ROLES) {
    const tinybars = hbar[role.id] ?? role.tinybars;
    if (role.kind === "key-only") {
      items.push(fileValue(text, role.keyName as string) ? { role, action: "keep", note: `${role.keyName} set` } : { role, action: "new-key" });
      continue;
    }
    const id = fileValue(text, role.idName as string);
    if (role.kind === "owner") {
      if (id) items.push({ role, action: "keep", note: `${role.idName} set${absent(ownerKeyPath) ? ` (no ${DEMO_OWNER_KEY_FILE} here: its key is wherever it was made)` : ""}` });
      else items.push(absent(ownerKeyPath) ? { role, action: "create", tinybars } : { role, action: "resume", tinybars });
      continue;
    }
    const key = fileValue(text, role.keyName as string);
    if (id && key) items.push({ role, action: "keep", note: `${role.idName} and ${role.keyName} set` });
    else if (id) items.push({ role, action: "incomplete", note: `${role.idName} set but ${role.keyName} empty: left alone (fill the key by hand, or empty both)` });
    else if (key) items.push({ role, action: "resume", tinybars });
    else items.push({ role, action: "create", tinybars });
  }
  let totalTinybars = 0n;
  let creations = 0;
  let associations = 0;
  for (const i of items) {
    if (i.action === "create" || i.action === "resume") {
      totalTinybars += i.tinybars;
      creations++;
      associations += i.role.associateTokens.length;
    }
  }
  return { items, totalTinybars, creations, associations, incomplete: items.filter((i) => i.action === "incomplete").length };
}

function associatedWith(role: Role): string {
  return role.associateTokens.length > 0 ? `; associated with ${role.associateTokens.join(", ")} before ${role.idName} is written` : "";
}

export function describePlanItem(item: PlanItem, ownerKeyName: string): string {
  const r = item.role;
  switch (item.action) {
    case "keep":
      return `${r.label}: kept (${item.note})`;
    case "incomplete":
      return `${r.label}: INCOMPLETE, ${item.note}`;
    case "new-key":
      return `${r.label}: new key in ${r.keyName} (a key only, no account)`;
    case "create":
      return `${r.label}: new account, ${formatHbar(item.tinybars)} HBAR, ${r.maxAutoAssociations} automatic association slot(s) -> ${r.idName}${r.kind === "owner" ? ` (key in ${ownerKeyName})` : `, ${r.keyName}`}${associatedWith(r)}`;
    case "resume":
      return `${r.label}: key already written (${r.kind === "owner" ? ownerKeyName : r.keyName}), ${r.idName} empty: recorded if its account exists (by its EVM address), else created with ${formatHbar(item.tinybars)} HBAR${associatedWith(r)}`;
  }
}

/** `--hbar operator=200,faucet=60` → tinybars per role. Throws a message without any value of the file. */
export function parseHbarOverrides(text: string | undefined): Partial<Record<RoleId, bigint>> {
  const out: Partial<Record<RoleId, bigint>> = {};
  if (!text) return out;
  for (const part of text.split(",").map((s) => s.trim()).filter(Boolean)) {
    const m = /^([a-z-]+)=(\d+(?:\.\d{1,8})?)$/.exec(part);
    if (!m) throw new OpsError(`--hbar: "${part}" is not role=HBAR`);
    const role = ACCOUNT_ROLES.find((r) => r.id === m[1]);
    if (!role || role.kind === "key-only") throw new OpsError(`--hbar: unknown account role "${m[1]}" (${ACCOUNT_ROLES.filter((r) => r.kind !== "key-only").map((r) => r.id).join(", ")})`);
    const [whole, frac = ""] = (m[2] as string).split(".");
    const tinybars = BigInt(whole as string) * HBAR + BigInt(frac.padEnd(8, "0"));
    if (tinybars <= 0n || tinybars > MAX_ROLE_TINYBARS) throw new OpsError(`--hbar: ${role.id} must be above 0 and at most ${formatHbar(MAX_ROLE_TINYBARS)} HBAR`);
    out[role.id] = tinybars;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The run

export class AccountsStopped extends OpsError {
  override name = "AccountsStopped";
}

function keyHex(key: PrivateKey): `0x${string}` {
  const raw = key.toStringRaw().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(raw)) throw new OpsError("a generated key has an unexpected shape");
  return `0x${raw}`;
}

function evmOf(key: PrivateKey): string {
  return `0x${key.publicKey.toEvmAddress().toLowerCase()}`;
}

function readKeyHex(hex: string, what: string): PrivateKey {
  try {
    return PrivateKey.fromStringECDSA(hex.trim().replace(/^0x/i, ""));
  } catch {
    throw new OpsError(`${what} is not an ECDSA secp256k1 private key`);
  }
}

export type RunOptions = {
  envPath: string;
  ownerKeyPath: string;
  plan: Plan;
  print: SafePrinter;
  deps: AccountsDeps;
};

export type RunResult = { created: string[]; recorded: string[]; keys: string[] };

/**
 * Carries out the plan. Each step re-reads the file and writes it atomically, the key first, then
 * the id right after the creation. Stops at the first failure (an `OpsError` whose message names
 * what is on disk and what to do).
 */
export async function runAccounts(o: RunOptions): Promise<RunResult> {
  const result: RunResult = { created: [], recorded: [], keys: [] };
  const write = (updates: ReadonlyArray<readonly [string, string]>) => writeEnvFileAtomic(o.envPath, setDotEnvValues(readEnvFile(o.envPath), updates));
  let creator: AccountCreator | null = null;
  /** Associates `tokenIds` (paid by the platform, signed by `key`); a failure stops the run with the id still empty. */
  const associate = async (role: Role, accountId: string, key: PrivateKey, evm: string, tokenIds: readonly string[]): Promise<void> => {
    creator ??= o.deps.creator();
    let txId: string;
    try {
      ({ txId } = await creator.associate({ accountId, key, tokenIds }));
    } catch (error) {
      const where = role.kind === "owner" ? o.ownerKeyPath : role.keyName;
      throw new AccountsStopped(`${role.label}: ${accountId} exists but its association with ${tokenIds.join(", ")} failed (${error instanceof Error ? error.message : "unknown"}); ${role.idName} is left empty and its key kept in ${where}: run again (the account is found by its EVM address ${evm}, associated, then recorded)`);
    }
    o.print.line(`${role.label}: ${accountId} associated with ${tokenIds.join(", ")}, ${hashscanTransactionUrl(txId)}`);
  };
  try {
    for (const item of o.plan.items) {
      const role = item.role;
      if (item.action === "keep" || item.action === "incomplete") continue;
      if (item.action === "new-key") {
        const key = PrivateKey.generateECDSA();
        const hex = keyHex(key);
        o.print.addSecret(hex);
        write([[role.keyName as string, hex]]);
        result.keys.push(role.id);
        o.print.line(`${role.label}: new key in ${role.keyName}, EVM address ${evmOf(key)} (MACHINE_VERIFIER_ADDRESS at step 2)`);
        continue;
      }

      // 1. the key, on disk before anything is sent
      let key: PrivateKey;
      if (item.action === "create") {
        key = PrivateKey.generateECDSA();
        const hex = keyHex(key);
        o.print.addSecret(hex);
        if (role.kind === "owner") createSecretFile(o.ownerKeyPath, `${hex}\n`);
        else write([[role.keyName as string, hex]]);
      } else {
        const raw = role.kind === "owner" ? readGuarded(o.ownerKeyPath, "the demo owner's key file") : (fileValue(readEnvFile(o.envPath), role.keyName as string) ?? "");
        key = readKeyHex(raw, role.kind === "owner" ? DEMO_OWNER_KEY_FILE : (role.keyName as string));
        o.print.addSecret(keyHex(key));
      }
      const evm = evmOf(key);
      const publicKey = key.publicKey.toStringRaw().toLowerCase();

      // 2. an earlier run may have created it: look it up by the key's EVM address
      if (item.action === "resume") {
        let found: LedgerAccount | null;
        try {
          found = await o.deps.lookup(evm);
        } catch {
          throw new AccountsStopped(`${role.label}: the mirror node did not answer for ${evm}; nothing sent, run again`);
        }
        if (found !== null) {
          if (found.deleted || found.ecdsaPublicKey !== publicKey) throw new AccountsStopped(`${role.label}: ${found.accountId} has the EVM address ${evm} but ${found.deleted ? "is deleted" : "another key"}: left alone, fix it by hand`);
          if (role.associateTokens.length > 0) {
            let held: ReadonlySet<string>;
            try {
              held = await o.deps.tokensOf(found.accountId);
            } catch {
              throw new AccountsStopped(`${role.label}: the mirror node did not answer for the tokens of ${found.accountId}; nothing sent, run again`);
            }
            const missing = role.associateTokens.filter((t) => !held.has(t));
            if (missing.length > 0) await associate(role, found.accountId, key, evm, missing);
          }
          write([[role.idName as string, found.accountId]]);
          result.recorded.push(found.accountId);
          o.print.line(`${role.label}: ${found.accountId} found (created by an earlier run), recorded in ${role.idName}; EVM ${evm}, ${formatHbar(found.balanceTinybars)} HBAR, ${hashscanAccountUrl(found.accountId)}`);
          continue;
        }
      }

      // 3. the account, then its id right away
      creator ??= o.deps.creator();
      const tinybars = (item as { tinybars: bigint }).tinybars;
      let made: { accountId: string; txId: string };
      try {
        made = await creator.create({ key, initialTinybars: tinybars, maxAutoAssociations: role.maxAutoAssociations });
      } catch (error) {
        const where = role.kind === "owner" ? o.ownerKeyPath : role.keyName;
        throw new AccountsStopped(`${role.label}: creation failed (${error instanceof Error ? error.message : "unknown"}); its key is kept in ${where} with ${role.idName} empty: run again (an account created anyway is found by its EVM address ${evm} and recorded)`);
      }
      if (!isEntityId(made.accountId)) throw new AccountsStopped(`${role.label}: the receipt has no account id; run again (found by its EVM address ${evm})`);
      if (role.associateTokens.length > 0) await associate(role, made.accountId, key, evm, role.associateTokens);
      write([[role.idName as string, made.accountId]]);
      result.created.push(made.accountId);
      o.print.line(`${role.label}: ${made.accountId} -> ${role.idName}; EVM ${evm}, ${formatHbar(tinybars)} HBAR, ${hashscanAccountUrl(made.accountId)}`);
    }
  } finally {
    creator?.close();
  }
  return result;
}

/**
 * Before anything is sent: the platform account exists, its key is the file's (an ECDSA key), and
 * its balance covers the initial balances plus `CREATE_FEE_TINYBARS` per creation and
 * `ASSOCIATION_FEE_TINYBARS` per token association.
 */
export async function checkPlatform(lookup: AccountsDeps["lookup"], platformId: string, platformPublicKey: string | null, plan: Plan): Promise<{ ok: boolean; lines: string[] }> {
  const fees = BigInt(plan.creations) * CREATE_FEE_TINYBARS + BigInt(plan.associations) * ASSOCIATION_FEE_TINYBARS;
  const need = plan.totalTinybars + fees;
  let account: LedgerAccount | null;
  try {
    account = await lookup(platformId);
  } catch {
    return { ok: false, lines: [`platform ${platformId}: the mirror node did not answer; nothing sent`] };
  }
  if (account === null || account.deleted) return { ok: false, lines: [`platform ${platformId}: ${account ? "deleted" : "does not exist on Hedera testnet"}`] };
  const lines: string[] = [];
  let ok = true;
  if (platformPublicKey !== null && account.ecdsaPublicKey !== platformPublicKey) {
    lines.push(`platform ${platformId}: PLATFORM_PRIVATE_KEY does NOT match its key (an ECDSA portal account is needed)`);
    ok = false;
  }
  const after = account.balanceTinybars - need;
  if (after < 0n) {
    lines.push(`platform ${platformId}: ${formatHbar(account.balanceTinybars)} HBAR, below the ${formatHbar(need)} HBAR needed (${formatHbar(plan.totalTinybars)} + ${formatHbar(fees)} fees): fund it at the portal faucet, or lower --hbar`);
    ok = false;
  } else {
    lines.push(`platform ${platformId}: ${formatHbar(account.balanceTinybars)} HBAR, covers the ${formatHbar(need)} HBAR needed (${formatHbar(plan.totalTinybars)} + fees)`);
    const platformMin = minTinybarsOf("PLATFORM_ACCOUNT_ID");
    if (after < platformMin) lines.push(`  note: the platform keeps ≈ ${formatHbar(after)} HBAR, below the ≈ ${formatHbar(platformMin)} HBAR of its own steps (runbook step 1): fund it again before step 2`);
  }
  return { ok, lines };
}
