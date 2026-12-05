import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { PrivateKey } from "@hiero-ledger/sdk";
import { describe, expect, it } from "vitest";
import { ACCOUNT_ROLES, ASSOCIATION_FEE_TINYBARS, DEMO_OWNER_KEY_FILE, DEMO_OWNER_TOKENS, envTempPath, setDotEnvValues, writeEnvFileAtomic, type AccountCreator, type LedgerAccount } from "../src/accounts.ts";
import { associationTransaction, createAccountsCli } from "../src/cli/createAccounts.ts";
import { OPS_MAX_TRANSACTION_FEE_HBAR, testnetClient } from "../src/hiero.ts";
import type { LoadedKey } from "../src/keys.ts";
import { parseDotEnv } from "../src/env.ts";
import { FAKE_PLATFORM_KEY, REPO_ROOT, capture, keyForms } from "./helpers.ts";

const HBAR = 100_000_000n;
const PLATFORM_ID = "0.0.7001";
const PLATFORM_PUBLIC = PrivateKey.fromStringECDSA(FAKE_PLATFORM_KEY.slice(2)).publicKey.toStringRaw().toLowerCase();
const FAKE_OPERATOR_KEY = `0x${"3c".repeat(32)}`;

/** A temp folder with a `.env` made from `.env.example`, the platform filled, mode 0600. */
function tempEnv(extra: Record<string, string> = {}, mode = 0o600): { dir: string; path: string; values(): Map<string, string>; bytes(): string } {
  const dir = mkdtempSync(join(tmpdir(), "ops-accounts-"));
  const path = join(dir, ".env");
  let text = readFileSync(join(REPO_ROOT, ".env.example"), "utf8");
  text = setDotEnvValues(text, [
    ["PLATFORM_ACCOUNT_ID", PLATFORM_ID],
    ["PLATFORM_PRIVATE_KEY", FAKE_PLATFORM_KEY],
  ]);
  for (const [name, value] of Object.entries(extra)) text = setDotEnvValues(text, [[name, value]]);
  writeFileSync(path, text, { mode });
  chmodSync(path, mode);
  return { dir, path, values: () => parseDotEnv(readFileSync(path, "utf8")).values, bytes: () => readFileSync(path, "utf8") };
}

type FakeLedger = {
  accounts: Map<string, LedgerAccount>;
  created: Array<{ evm: string; tinybars: bigint; slots: number }>;
  /** Token associations per account id. */
  tokens: Map<string, Set<string>>;
  associations: Array<{ accountId: string; tokenIds: string[]; signer: string }>;
  lookup: (idOrEvm: string) => Promise<LedgerAccount | null>;
  tokensOf: (accountId: string) => Promise<ReadonlySet<string>>;
  creator: () => AccountCreator;
  closed: number;
};

/**
 * An offline ledger: the platform funded with `platformHbar`; `failAt` (1-based) makes that creation
 * throw; `associateFails` makes every association throw (the account stays unassociated).
 */
function fakeLedger(options: { platformHbar?: bigint; failAt?: number; failMessage?: string; createdAnyway?: boolean; associateFails?: boolean } = {}): FakeLedger {
  const accounts = new Map<string, LedgerAccount>();
  const tokens = new Map<string, Set<string>>();
  accounts.set(PLATFORM_ID, { accountId: PLATFORM_ID, deleted: false, ecdsaPublicKey: PLATFORM_PUBLIC, evmAddress: null, balanceTinybars: (options.platformHbar ?? 1000n) * HBAR });
  let next = 8100;
  const ledger: FakeLedger = {
    accounts,
    created: [],
    tokens,
    associations: [],
    closed: 0,
    lookup: async (idOrEvm) => accounts.get(idOrEvm.toLowerCase()) ?? null,
    tokensOf: async (accountId) => new Set(tokens.get(accountId) ?? []),
    creator: () => ({
      async create({ key, initialTinybars, maxAutoAssociations }) {
        const evm = `0x${key.publicKey.toEvmAddress().toLowerCase()}`;
        const add = () => {
          const accountId = `0.0.${next++}`;
          const account = { accountId, deleted: false, ecdsaPublicKey: key.publicKey.toStringRaw().toLowerCase(), evmAddress: evm, balanceTinybars: initialTinybars };
          accounts.set(accountId, account);
          accounts.set(evm, account);
          return accountId;
        };
        if (options.failAt !== undefined && ledger.created.length + 1 === options.failAt) {
          // the receipt timed out: maybe the account exists anyway
          if (options.createdAnyway) add();
          ledger.created.push({ evm, tinybars: -1n, slots: maxAutoAssociations });
          throw new Error(options.failMessage ?? "account creation failed: RECEIPT_TIMEOUT");
        }
        const accountId = add();
        ledger.created.push({ evm, tinybars: initialTinybars, slots: maxAutoAssociations });
        return { accountId, txId: `${PLATFORM_ID}-1796380000-000000001` };
      },
      async associate({ accountId, key, tokenIds }) {
        const account = accounts.get(accountId);
        // Hedera: the account's own key must sign its association
        if (!account || account.ecdsaPublicKey !== key.publicKey.toStringRaw().toLowerCase()) throw new Error("association failed: INVALID_SIGNATURE");
        if (options.associateFails) throw new Error("association failed: INSUFFICIENT_TX_FEE");
        const held = tokens.get(accountId) ?? new Set<string>();
        for (const t of tokenIds) {
          if (held.has(t)) throw new Error("association failed: TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT");
          held.add(t);
        }
        tokens.set(accountId, held);
        ledger.associations.push({ accountId, tokenIds: [...tokenIds], signer: account.evmAddress ?? "" });
        return { txId: `${PLATFORM_ID}-1796380001-000000001` };
      },
      close: () => void ledger.closed++,
    }),
  };
  return ledger;
}

const ACCOUNT_SETTINGS = ACCOUNT_ROLES.filter((r) => r.kind === "account");

/** Nothing printed may hold a key: no run of 64 hex digits, none of the file's keys in any form. */
function expectNoKey(text: string, envFile?: string): void {
  expect(text).not.toMatch(/[0-9a-fA-F]{64}/);
  for (const form of keyForms(FAKE_PLATFORM_KEY)) expect(text).not.toContain(form);
  if (envFile) {
    for (const [name, value] of parseDotEnv(readFileSync(envFile, "utf8")).values) {
      if (/KEY/.test(name) && value) for (const form of keyForms(value)) expect(text).not.toContain(form);
    }
  }
  expect(text).not.toContain("@");
}

describe("create-accounts: the plan", () => {
  it("dry run: prints the plan and the total, checks the platform's balance, sends and writes nothing", async () => {
    const env = tempEnv();
    const before = env.bytes();
    const mtime = statSync(env.path).mtimeMs;
    const ledger = fakeLedger();
    let built = 0;
    const io = capture();
    const code = await createAccountsCli(["--dotenv", env.path, "--dry-run"], { env: {}, ...io }, { lookup: ledger.lookup, tokensOf: ledger.tokensOf, creator: () => (built++, ledger.creator()) });
    expect(code).toBe(0);
    expect(built).toBe(0);
    expect(env.bytes()).toBe(before);
    expect(statSync(env.path).mtimeMs).toBe(mtime);
    expect(existsSync(join(env.dir, DEMO_OWNER_KEY_FILE))).toBe(false);
    const out = io.text();
    // 30 + 170 + 10 + 10 + 45 + 5 + 40, each + 1
    expect(out).toContain("total: 7 account(s), 317 HBAR of initial balances");
    expect(out).toContain("machine operator: new account, 171 HBAR, 0 automatic association slot(s) -> OPERATOR_ID, OPERATOR_KEY");
    expect(out).toContain("machine verifier: new key in VERIFIER_KEY (a key only, no account)");
    expect(out).toContain("demo owner: new account, 41 HBAR, 10 automatic association slot(s) -> API_DEMO_OWNER");
    expect(out).toContain(`platform ${PLATFORM_ID}: 1000 HBAR, covers the 330 HBAR needed`);
    expect(out).toContain("dry run: nothing sent, nothing written");
    expectNoKey(out, env.path);
  });

  it("--hbar overrides one role's initial balance; an unknown role or a bad amount is refused", async () => {
    const env = tempEnv();
    const io = capture();
    expect(await createAccountsCli(["--dotenv", env.path, "--dry-run", "--hbar", "operator=200,faucet=60.5"], { env: {}, ...io }, { lookup: fakeLedger().lookup })).toBe(0);
    expect(io.text()).toContain("machine operator: new account, 200 HBAR");
    expect(io.text()).toContain("faucet: new account, 60.5 HBAR");
    for (const bad of ["machine-verifier=5", "nobody=5", "operator=0", "operator=5000", "operator=abc"]) {
      const io2 = capture();
      expect(await createAccountsCli(["--dotenv", env.path, "--dry-run", "--hbar", bad], { env: {}, ...io2 }, { lookup: fakeLedger().lookup })).toBe(1);
      expect(io2.text()).toContain("--hbar");
    }
  });

  it("needs --dotenv", async () => {
    const io = capture();
    expect(await createAccountsCli(["--dry-run"], { env: {}, ...io })).toBe(2);
    expect(io.text()).toContain("usage: create-accounts --dotenv <file>");
  });
});

describe("create-accounts: a run", () => {
  it("creates every empty role from the platform, writes each id and key (0x + 64 hex) in the 0600 file, prints public facts only", async () => {
    const env = tempEnv();
    const ledger = fakeLedger();
    const io = capture();
    const code = await createAccountsCli(["--dotenv", env.path], { env: {}, ...io }, { lookup: ledger.lookup, tokensOf: ledger.tokensOf, creator: ledger.creator });
    expect(code).toBe(0);
    expect(ledger.created).toHaveLength(7);
    expect(ledger.closed).toBe(1);
    const values = env.values();
    for (const role of ACCOUNT_SETTINGS) {
      const id = values.get(role.idName as string) as string;
      const key = values.get(role.keyName as string) as string;
      expect(id).toMatch(/^0\.0\.\d+$/);
      expect(key).toMatch(/^0x[0-9a-f]{64}$/);
      // the account created is this key's, with its EVM alias
      const account = ledger.accounts.get(id) as LedgerAccount;
      expect(account.evmAddress).toBe(`0x${PrivateKey.fromStringECDSA(key.slice(2)).publicKey.toEvmAddress().toLowerCase()}`);
      expect(account.balanceTinybars).toBe(role.tinybars);
      expect(io.text()).toContain(`${role.label}: ${id} -> ${role.idName}; EVM ${account.evmAddress}, `);
      expect(io.text()).toContain(`https://hashscan.io/testnet/account/${id}`);
    }
    expect(values.get("VERIFIER_KEY")).toMatch(/^0x[0-9a-f]{64}$/);
    // the demo owner: its public id in the .env, its key in its own 0600 file only
    const owner = values.get("API_DEMO_OWNER") as string;
    const ownerKeyPath = join(env.dir, DEMO_OWNER_KEY_FILE);
    const ownerKey = readFileSync(ownerKeyPath, "utf8");
    expect(ownerKey).toMatch(/^0x[0-9a-f]{64}\n$/);
    expect(statSync(ownerKeyPath).mode & 0o777).toBe(0o600);
    expect(env.bytes()).not.toContain(ownerKey.trim().slice(2));
    expect(ledger.accounts.get(owner)?.evmAddress).toBe(`0x${PrivateKey.fromStringECDSA(ownerKey.trim().slice(2)).publicKey.toEvmAddress().toLowerCase()}`);
    expect(ledger.created.at(-1)?.slots).toBe(10);
    // the file keeps its mode, its other lines, and the platform
    expect(statSync(env.path).mode & 0o777).toBe(0o600);
    expect(values.get("PLATFORM_ACCOUNT_ID")).toBe(PLATFORM_ID);
    expect(values.get("HEDERA_JSON_RPC_URL")).toBe("https://testnet.hashio.io/api");
    expect(env.bytes().split("\n").length).toBe(readFileSync(join(REPO_ROOT, ".env.example"), "utf8").split("\n").length);
    const out = io.text();
    expectNoKey(out, env.path);
    expect(out).not.toContain(ownerKey.trim().slice(2));
    expect(out).toContain("done: 7 account(s) created, 0 recorded, 1 key(s) written");
    // a second run has nothing to do
    const again = capture();
    expect(await createAccountsCli(["--dotenv", env.path], { env: {}, ...again }, { lookup: ledger.lookup, tokensOf: ledger.tokensOf, creator: ledger.creator })).toBe(0);
    expect(again.text()).toContain("nothing to create: every role is set");
    expect(ledger.created).toHaveLength(7);
  });

  it("never replaces a set value; a half-set role is left alone and named (exit 1)", async () => {
    const env = tempEnv({ OPERATOR_ID: "0.0.7777", OPERATOR_KEY: FAKE_OPERATOR_KEY, FAUCET_ACCOUNT_ID: "0.0.7778", API_DEMO_OWNER: "0.0.7779" });
    const ledger = fakeLedger();
    const io = capture();
    const code = await createAccountsCli(["--dotenv", env.path], { env: {}, ...io }, { lookup: ledger.lookup, tokensOf: ledger.tokensOf, creator: ledger.creator });
    expect(code).toBe(1);
    const values = env.values();
    expect(values.get("OPERATOR_ID")).toBe("0.0.7777");
    expect(values.get("OPERATOR_KEY")).toBe(FAKE_OPERATOR_KEY);
    expect(values.get("FAUCET_ACCOUNT_ID")).toBe("0.0.7778");
    expect(values.get("FAUCET_PRIVATE_KEY")).toBe("");
    expect(values.get("API_DEMO_OWNER")).toBe("0.0.7779");
    expect(existsSync(join(env.dir, DEMO_OWNER_KEY_FILE))).toBe(false);
    expect(ledger.created).toHaveLength(4); // vault deployer, skill verifier, creator, demo runner
    expect(io.text()).toContain("machine operator: kept (OPERATOR_ID and OPERATOR_KEY set)");
    expect(io.text()).toContain("faucet: INCOMPLETE, FAUCET_ACCOUNT_ID set but FAUCET_PRIVATE_KEY empty: left alone");
    expectNoKey(io.text(), env.path);
    for (const form of keyForms(FAKE_OPERATOR_KEY)) expect(io.text()).not.toContain(form);
  });

  it("setDotEnvValues: fills an empty line (keeping export), appends a missing name, refuses a set one", () => {
    const text = "A=\nexport B=\nC=0.0.5\n";
    expect(setDotEnvValues(text, [["A", "0.0.1"], ["B", "0.0.2"], ["D", "0.0.4"]])).toBe("A=0.0.1\nexport B=0.0.2\nC=0.0.5\nD=0.0.4\n");
    expect(() => setDotEnvValues(text, [["C", "0.0.9"]])).toThrow("C is already set in the file: never replaced");
    expect(() => setDotEnvValues(text, [["A", "0.0.1\nC=0.0.9"]])).toThrow("refused value shape");
  });

  it("a failure in the middle: the accounts created are in the file, the failed one's key is kept with its id empty, the rest untouched; a new run finishes", async () => {
    const env = tempEnv();
    const ledger = fakeLedger({ failAt: 3 });
    const io = capture();
    expect(await createAccountsCli(["--dotenv", env.path], { env: {}, ...io }, { lookup: ledger.lookup, tokensOf: ledger.tokensOf, creator: ledger.creator })).toBe(1);
    let values = env.values();
    expect(values.get("VAULT_DEPLOYER_ACCOUNT_ID")).toMatch(/^0\.0\.\d+$/);
    expect(values.get("OPERATOR_ID")).toMatch(/^0\.0\.\d+$/);
    expect(values.get("VERIFIER_KEY")).toMatch(/^0x[0-9a-f]{64}$/);
    // the third creation (skill verifier) failed: its key is on disk, its id is empty
    expect(values.get("VERIFIER_ACCOUNT_ID")).toBe("");
    const keptKey = values.get("VERIFIER_PRIVATE_KEY") as string;
    expect(keptKey).toMatch(/^0x[0-9a-f]{64}$/);
    for (const name of ["SKILL_CREATOR_ACCOUNT_ID", "SKILL_CREATOR_PRIVATE_KEY", "FAUCET_ACCOUNT_ID", "DEMO_RUNNER_ACCOUNT_ID", "API_DEMO_OWNER"]) expect(values.get(name)).toBe("");
    expect(existsSync(join(env.dir, DEMO_OWNER_KEY_FILE))).toBe(false);
    expect(statSync(env.path).mode & 0o777).toBe(0o600);
    expect(io.text()).toContain("skill verifier: creation failed (account creation failed: RECEIPT_TIMEOUT); its key is kept in VERIFIER_PRIVATE_KEY with VERIFIER_ACCOUNT_ID empty: run again");
    expectNoKey(io.text(), env.path);
    // no temporary file left behind
    expect(execFileSync("ls", ["-A", env.dir], { encoding: "utf8" }).trim().split("\n")).toEqual([".env"]);

    // the next run: the account was not created, so it is created with the key already written
    const io2 = capture();
    const ok = fakeLedger();
    expect(await createAccountsCli(["--dotenv", env.path], { env: {}, ...io2 }, { lookup: ledger.lookup, tokensOf: ledger.tokensOf, creator: ok.creator })).toBe(0);
    values = env.values();
    expect(values.get("VERIFIER_PRIVATE_KEY")).toBe(keptKey);
    expect(values.get("VERIFIER_ACCOUNT_ID")).toMatch(/^0\.0\.\d+$/);
    expect(ok.created[0]?.evm).toBe(`0x${PrivateKey.fromStringECDSA(keptKey.slice(2)).publicKey.toEvmAddress().toLowerCase()}`);
    expect(ok.created).toHaveLength(5);
    expectNoKey(io2.text(), env.path);
  });

  it("a creation that failed but happened anyway: the next run finds it by its EVM address and records it, without creating it twice", async () => {
    const env = tempEnv();
    const ledger = fakeLedger({ failAt: 1, createdAnyway: true });
    expect(await createAccountsCli(["--dotenv", env.path], { env: {}, ...capture() }, { lookup: ledger.lookup, tokensOf: ledger.tokensOf, creator: ledger.creator })).toBe(1);
    const key = env.values().get("VAULT_DEPLOYER_PRIVATE_KEY") as string;
    expect(env.values().get("VAULT_DEPLOYER_ACCOUNT_ID")).toBe("");
    const io = capture();
    const sent = fakeLedger();
    expect(await createAccountsCli(["--dotenv", env.path], { env: {}, ...io }, { lookup: ledger.lookup, tokensOf: ledger.tokensOf, creator: sent.creator })).toBe(0);
    const id = env.values().get("VAULT_DEPLOYER_ACCOUNT_ID") as string;
    expect(ledger.accounts.get(id)?.ecdsaPublicKey).toBe(PrivateKey.fromStringECDSA(key.slice(2)).publicKey.toStringRaw().toLowerCase());
    expect(io.text()).toContain(`vault deployer: ${id} found (created by an earlier run), recorded in VAULT_DEPLOYER_ACCOUNT_ID`);
    expect(sent.created).toHaveLength(6); // the others, not the vault deployer again
    expectNoKey(io.text(), env.path);
  });

  it("the demo owner after a failure: its key file is kept and reused, never replaced", async () => {
    const env = tempEnv({ VAULT_DEPLOYER_ACCOUNT_ID: "0.0.1", VAULT_DEPLOYER_PRIVATE_KEY: FAKE_OPERATOR_KEY, OPERATOR_ID: "0.0.2", OPERATOR_KEY: FAKE_OPERATOR_KEY, VERIFIER_KEY: FAKE_OPERATOR_KEY, VERIFIER_ACCOUNT_ID: "0.0.3", VERIFIER_PRIVATE_KEY: FAKE_OPERATOR_KEY, SKILL_CREATOR_ACCOUNT_ID: "0.0.4", SKILL_CREATOR_PRIVATE_KEY: FAKE_OPERATOR_KEY, FAUCET_ACCOUNT_ID: "0.0.5", FAUCET_PRIVATE_KEY: FAKE_OPERATOR_KEY, DEMO_RUNNER_ACCOUNT_ID: "0.0.6", DEMO_RUNNER_PRIVATE_KEY: FAKE_OPERATOR_KEY });
    const failing = fakeLedger({ failAt: 1 });
    expect(await createAccountsCli(["--dotenv", env.path], { env: {}, ...capture() }, { lookup: failing.lookup, tokensOf: failing.tokensOf, creator: failing.creator })).toBe(1);
    const ownerKeyPath = join(env.dir, DEMO_OWNER_KEY_FILE);
    const key = readFileSync(ownerKeyPath, "utf8");
    const ok = fakeLedger();
    const io = capture();
    expect(await createAccountsCli(["--dotenv", env.path], { env: {}, ...io }, { lookup: ok.lookup, tokensOf: ok.tokensOf, creator: ok.creator })).toBe(0);
    expect(readFileSync(ownerKeyPath, "utf8")).toBe(key);
    expect(ok.created[0]?.evm).toBe(`0x${PrivateKey.fromStringECDSA(key.trim().slice(2)).publicKey.toEvmAddress().toLowerCase()}`);
    expect(env.values().get("API_DEMO_OWNER")).toMatch(/^0\.0\.\d+$/);
    expectNoKey(io.text(), env.path);
  });
});

describe("create-accounts: refusals (nothing sent, nothing written)", () => {
  async function refused(env: { path: string; bytes(): string }, args: string[] = [], shell: Record<string, string> = {}, ledger = fakeLedger()): Promise<string> {
    const before = existsSync(env.path) ? env.bytes() : "";
    let built = 0;
    const io = capture();
    expect(await createAccountsCli(["--dotenv", env.path, ...args], { env: shell, ...io }, { lookup: ledger.lookup, tokensOf: ledger.tokensOf, creator: () => (built++, ledger.creator()) })).toBe(1);
    expect(built).toBe(0);
    expect(ledger.created).toHaveLength(0);
    if (before) expect(env.bytes()).toBe(before);
    expectNoKey(io.text());
    return io.text();
  }

  it("a file other users can read or write", async () => {
    for (const mode of [0o644, 0o640, 0o602]) expect(await refused(tempEnv({}, mode))).toContain("readable or writable by other users: chmod 600");
  });

  it("a symlink, even to a 0600 file", async () => {
    const real = tempEnv();
    const dir = mkdtempSync(join(tmpdir(), "ops-accounts-link-"));
    const link = join(dir, ".env");
    symlinkSync(real.path, link);
    expect(await refused({ path: link, bytes: real.bytes })).toContain("is a symlink: refused");
    expect(existsSync(join(dir, DEMO_OWNER_KEY_FILE))).toBe(false);
  });

  it("a file that does not exist", async () => {
    const io = capture();
    expect(await createAccountsCli(["--dotenv", join(tmpdir(), "no-such-dir-ops", ".env")], { env: {}, ...io })).toBe(1);
    expect(io.text()).toContain("cannot read the env file");
  });

  it("any network but testnet: mainnet in the file or the shell, a mainnet mirror node, the local mode", async () => {
    expect(await refused(tempEnv(), [], { HEDERA_NETWORK: "mainnet" })).toContain("testnet only");
    const env = tempEnv();
    writeFileSync(env.path, env.bytes().replace("HEDERA_NETWORK=testnet", "HEDERA_NETWORK=previewnet"));
    expect(await refused(env)).toContain("testnet only");
    expect(await refused(tempEnv(), ["--dry-run"], { MIRROR_NODE_URL: "https://mainnet.mirrornode.hedera.com" })).toContain("mainnet");
    expect(await refused(tempEnv(), [], { HEDERA_LOCAL_REHEARSAL: "1", HEDERA_JSON_RPC_URL: "http://127.0.0.1:7546", MIRROR_NODE_URL: "http://127.0.0.1:5551" })).toContain("no local mode");
  });

  it("a platform balance below the total plus fees", async () => {
    const out = await refused(tempEnv(), [], {}, fakeLedger({ platformHbar: 300n }));
    expect(out).toContain(`platform ${PLATFORM_ID}: 300 HBAR, below the 330 HBAR needed`);
    expect(out).toContain("refused: nothing sent, nothing written");
  });

  it("a platform key that is not the account's", async () => {
    const ledger = fakeLedger();
    (ledger.accounts.get(PLATFORM_ID) as LedgerAccount).ecdsaPublicKey = "02".padEnd(66, "1");
    expect(await refused(tempEnv(), [], {}, ledger)).toContain("PLATFORM_PRIVATE_KEY does NOT match its key");
  });

  it("no platform account in the file", async () => {
    const env = tempEnv();
    writeFileSync(env.path, env.bytes().replace(`PLATFORM_ACCOUNT_ID=${PLATFORM_ID}`, "PLATFORM_ACCOUNT_ID="));
    expect(await refused(env)).toContain("PLATFORM_ACCOUNT_ID is not set");
  });

  it("an SDK error that quotes a key never reaches the output", async () => {
    const env = tempEnv();
    const ledger = fakeLedger({ failAt: 1, failMessage: `bad key ${FAKE_PLATFORM_KEY.slice(2)} and ${"ab".repeat(32)}` });
    const io = capture();
    expect(await createAccountsCli(["--dotenv", env.path], { env: {}, ...io }, { lookup: ledger.lookup, tokensOf: ledger.tokensOf, creator: ledger.creator })).toBe(1);
    expectNoKey(io.text(), env.path);
  });
});

describe("create-accounts: the demo owner's associations (testnet, December 5, 2026: a swap's token transfer did not use its automatic slots)", () => {
  /** Every role but the demo owner already set: a run makes the demo owner only. */
  const ALL_BUT_OWNER = { VAULT_DEPLOYER_ACCOUNT_ID: "0.0.1", VAULT_DEPLOYER_PRIVATE_KEY: FAKE_OPERATOR_KEY, OPERATOR_ID: "0.0.2", OPERATOR_KEY: FAKE_OPERATOR_KEY, VERIFIER_KEY: FAKE_OPERATOR_KEY, VERIFIER_ACCOUNT_ID: "0.0.3", VERIFIER_PRIVATE_KEY: FAKE_OPERATOR_KEY, SKILL_CREATOR_ACCOUNT_ID: "0.0.4", SKILL_CREATOR_PRIVATE_KEY: FAKE_OPERATOR_KEY, FAUCET_ACCOUNT_ID: "0.0.5", FAUCET_PRIVATE_KEY: FAKE_OPERATOR_KEY, DEMO_RUNNER_ACCOUNT_ID: "0.0.6", DEMO_RUNNER_PRIVATE_KEY: FAKE_OPERATOR_KEY };

  it("associates the demo owner with Circle USDC, SaucerSwap's test USDC and WHBAR, signed by its new key, before its id is written; no other role", async () => {
    expect(DEMO_OWNER_TOKENS).toEqual(["0.0.429274", "0.0.5449", "0.0.15058"]);
    expect(ACCOUNT_ROLES.filter((r) => r.associateTokens.length > 0).map((r) => r.id)).toEqual(["demo-owner"]);
    const env = tempEnv();
    const ledger = fakeLedger();
    const io = capture();
    expect(await createAccountsCli(["--dotenv", env.path], { env: {}, ...io }, { lookup: ledger.lookup, tokensOf: ledger.tokensOf, creator: ledger.creator })).toBe(0);
    const owner = env.values().get("API_DEMO_OWNER") as string;
    const ownerKey = readFileSync(join(env.dir, DEMO_OWNER_KEY_FILE), "utf8").trim();
    expect(ledger.associations).toEqual([{ accountId: owner, tokenIds: ["0.0.429274", "0.0.5449", "0.0.15058"], signer: `0x${PrivateKey.fromStringECDSA(ownerKey.slice(2)).publicKey.toEvmAddress().toLowerCase()}` }]);
    const out = io.text();
    // the association line comes before the id is recorded
    expect(out.indexOf(`demo owner: ${owner} associated with 0.0.429274, 0.0.5449, 0.0.15058`)).toBeGreaterThan(-1);
    expect(out.indexOf(`demo owner: ${owner} associated with`)).toBeLessThan(out.indexOf(`demo owner: ${owner} -> API_DEMO_OWNER`));
    expectNoKey(out, env.path);
  });

  it("the dry run names the associations and counts their fees in the platform check", async () => {
    const env = tempEnv(ALL_BUT_OWNER);
    const io = capture();
    expect(await createAccountsCli(["--dotenv", env.path, "--dry-run"], { env: {}, ...io }, { lookup: fakeLedger().lookup })).toBe(0);
    expect(io.text()).toContain("demo owner: new account, 41 HBAR, 10 automatic association slot(s) -> API_DEMO_OWNER");
    expect(io.text()).toContain("associated with 0.0.429274, 0.0.5449, 0.0.15058 before API_DEMO_OWNER is written");
    // 41 + 1 (creation) + 3 × 2 (associations)
    expect(ASSOCIATION_FEE_TINYBARS).toBe(2n * HBAR);
    expect(io.text()).toContain(`platform ${PLATFORM_ID}: 1000 HBAR, covers the 48 HBAR needed`);
  });

  it("a failed association leaves the id empty and the key kept; the next run finds the account, associates it and records it, without a second account", async () => {
    const env = tempEnv(ALL_BUT_OWNER);
    const options = { associateFails: true };
    const ledger = fakeLedger(options);
    const deps = { lookup: ledger.lookup, tokensOf: ledger.tokensOf, creator: ledger.creator };
    const io = capture();
    expect(await createAccountsCli(["--dotenv", env.path], { env: {}, ...io }, deps)).toBe(1);
    expect(env.values().get("API_DEMO_OWNER")).toBe("");
    const ownerKeyPath = join(env.dir, DEMO_OWNER_KEY_FILE);
    const key = readFileSync(ownerKeyPath, "utf8");
    expect(ledger.created).toHaveLength(1);
    expect(io.text()).toMatch(/demo owner: 0\.0\.\d+ exists but its association with 0\.0\.429274, 0\.0\.5449, 0\.0\.15058 failed \(association failed: INSUFFICIENT_TX_FEE\); API_DEMO_OWNER is left empty and its key kept in .*demo-owner\.key: run again/);
    expectNoKey(io.text(), env.path);

    // the fee fixed: the next run finds the account by its EVM address, associates it, records it
    options.associateFails = false;
    const io2 = capture();
    expect(await createAccountsCli(["--dotenv", env.path], { env: {}, ...io2 }, deps)).toBe(0);
    const owner = env.values().get("API_DEMO_OWNER") as string;
    expect(owner).toMatch(/^0\.0\.\d+$/);
    expect(readFileSync(ownerKeyPath, "utf8")).toBe(key);
    expect(ledger.created).toHaveLength(1);
    expect(ledger.associations.map((a) => [a.accountId, a.tokenIds])).toEqual([[owner, ["0.0.429274", "0.0.5449", "0.0.15058"]]]);
    expect(io2.text()).toContain(`demo owner: ${owner} found (created by an earlier run), recorded in API_DEMO_OWNER`);
    expectNoKey(io2.text(), env.path);
  });

  it("an account found already partly associated gets only the missing tokens; one fully associated gets none", async () => {
    const env = tempEnv(ALL_BUT_OWNER);
    const first = fakeLedger({ failAt: 1, createdAnyway: true });
    expect(await createAccountsCli(["--dotenv", env.path], { env: {}, ...capture() }, { lookup: first.lookup, tokensOf: first.tokensOf, creator: first.creator })).toBe(1);
    const evm = first.created[0]!.evm;
    const accountId = (first.accounts.get(evm) as LedgerAccount).accountId;
    first.tokens.set(accountId, new Set(["0.0.429274"]));
    const io = capture();
    expect(await createAccountsCli(["--dotenv", env.path], { env: {}, ...io }, { lookup: first.lookup, tokensOf: first.tokensOf, creator: first.creator })).toBe(0);
    expect(first.associations).toEqual([{ accountId, tokenIds: ["0.0.5449", "0.0.15058"], signer: evm }]);
    expect(env.values().get("API_DEMO_OWNER")).toBe(accountId);
  });

  it("stops without sending when the mirror node cannot say which tokens a found account holds", async () => {
    const env = tempEnv(ALL_BUT_OWNER);
    const first = fakeLedger({ failAt: 1, createdAnyway: true });
    expect(await createAccountsCli(["--dotenv", env.path], { env: {}, ...capture() }, { lookup: first.lookup, tokensOf: first.tokensOf, creator: first.creator })).toBe(1);
    const io = capture();
    const down = async (): Promise<ReadonlySet<string>> => {
      throw new Error("mirror down");
    };
    expect(await createAccountsCli(["--dotenv", env.path], { env: {}, ...io }, { lookup: first.lookup, tokensOf: down, creator: first.creator })).toBe(1);
    expect(first.associations).toHaveLength(0);
    expect(env.values().get("API_DEMO_OWNER")).toBe("");
    expect(io.text()).toContain("the mirror node did not answer for the tokens of");
  });

  it("the real association: the owner's account and the three tokens, under the ops fee cap (frozen offline, never sent)", () => {
    const client = testnetClient(PLATFORM_ID, { privateKey: PrivateKey.fromStringECDSA(FAKE_PLATFORM_KEY.slice(2)) } as LoadedKey);
    try {
      const tx = associationTransaction("0.0.7019310", DEMO_OWNER_TOKENS).freezeWith(client);
      expect(tx.accountId?.toString()).toBe("0.0.7019310");
      expect(tx.tokenIds?.map((t) => t.toString())).toEqual(["0.0.429274", "0.0.5449", "0.0.15058"]);
      // three associations ≈ 3.2 HBAR measured: under the 10 HBAR cap (the SDK's own default is 5)
      expect(OPS_MAX_TRANSACTION_FEE_HBAR).toBe(10);
      expect(tx.maxTransactionFee?.toTinybars().toString()).toBe("1000000000");
      expect(() => associationTransaction("0.0.7019310", [])).toThrow("no token to associate");
    } finally {
      client.close();
    }
  });
});

describe("create-accounts: the demo owner's key file", () => {
  it("is git-ignored next to the repository's .env", () => {
    expect(() => execFileSync("git", ["check-ignore", "-q", DEMO_OWNER_KEY_FILE], { cwd: REPO_ROOT })).not.toThrow();
  });
});

describe("create-accounts: the atomic write's temporary file", () => {
  // it holds every key until the rename; a kill before the rename leaves it behind
  const ROOT_CONTEXT_DOCKERIGNORES = [
    "enclave/deploy/docker/machine.Dockerfile.dockerignore",
    "enclave/fleet-host/deploy/fleet-host.Dockerfile.dockerignore",
    "ops/vps/services.Dockerfile.dockerignore",
  ];

  it("is git-ignored next to the repository's .env, whatever the file's name", () => {
    for (const target of [join(REPO_ROOT, ".env"), join(REPO_ROOT, "secrets.txt"), join(REPO_ROOT, "ops", ".env")]) {
      const tmp = envTempPath(target);
      expect(basename(tmp)).toMatch(/^\.env\.tmp-\d+-[0-9a-f]{12}$/);
      expect(() => execFileSync("git", ["check-ignore", "-q", tmp], { cwd: REPO_ROOT }), tmp).not.toThrow();
    }
  });

  it("is excluded by the .dockerignore of every image built from the repository root (**/.env.*)", () => {
    expect(basename(envTempPath(join(REPO_ROOT, ".env"))).startsWith(".env.")).toBe(true);
    for (const file of ROOT_CONTEXT_DOCKERIGNORES) {
      const lines = readFileSync(join(REPO_ROOT, file), "utf8").split("\n").map((l) => l.trim());
      expect(lines, file).toContain("**/.env.*");
    }
  });

  it("is gone after a write, which keeps mode 0600", () => {
    const env = tempEnv();
    writeEnvFileAtomic(env.path, setDotEnvValues(env.bytes(), [["FAUCET_ACCOUNT_ID", "0.0.9"]]));
    expect(readdirSync(env.dir)).toEqual([".env"]);
    expect(statSync(env.path).mode & 0o777).toBe(0o600);
    expect(env.values().get("FAUCET_ACCOUNT_ID")).toBe("0.0.9");
  });
});
