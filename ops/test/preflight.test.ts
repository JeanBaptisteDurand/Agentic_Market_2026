import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// the admission script's own constant (by path: ops does not depend on the deploy package)
import { MACHINE_FUNDING_TINYBARS } from "../../enclave/deploy/src/admission.ts";
import { preflightCli } from "../src/cli/preflight.ts";
import { MACHINE_FUNDING_HBAR, OPERATOR_MACHINES, OPERATOR_MIN_HBAR } from "../src/preflight.ts";
import { readPrivateKey } from "../src/keys.ts";
import { FAKE_CREATOR_KEY, FAKE_MACHINE_VERIFIER_KEY, FAKE_PLATFORM_KEY, FAKE_VERIFIER_KEY, REPO_ROOT, capture, keyForms, tempDeployments } from "./helpers.ts";

const FAKE_OPERATOR_KEY = `0x${"3c".repeat(32)}`;
const FAKE_DEPLOYER_KEY = `0x${"2d".repeat(32)}`;
const FAKE_FAUCET_KEY = `0x${"1e".repeat(32)}`;
const FAKE_DEMO_KEY = `0x${"0f".repeat(32)}`;
const BACKUP_URL = "https://testnet.relay.example/v1/FAKEAPIKEYFAKEAPIKEY0123";

const ENV: Record<string, string> = {
  HEDERA_NETWORK: "testnet",
  HEDERA_JSON_RPC_URL: "https://relay.example/api",
  HEDERA_JSON_RPC_BACKUP_URL: BACKUP_URL,
  HEDERA_JSON_RPC_LAST_RESORT_URL: "https://last.example/",
  MIRROR_NODE_URL: "https://mirror.example",
  PLATFORM_ACCOUNT_ID: "0.0.7001",
  PLATFORM_PRIVATE_KEY: FAKE_PLATFORM_KEY,
  VAULT_DEPLOYER_ACCOUNT_ID: "0.0.7004",
  VAULT_DEPLOYER_PRIVATE_KEY: FAKE_DEPLOYER_KEY,
  OPERATOR_ID: "0.0.7005",
  OPERATOR_KEY: FAKE_OPERATOR_KEY,
  VERIFIER_KEY: FAKE_MACHINE_VERIFIER_KEY,
  VERIFIER_ACCOUNT_ID: "0.0.7003",
  VERIFIER_PRIVATE_KEY: FAKE_VERIFIER_KEY,
  VERIFIER_REPORT_BASE_URL: "https://site.example/verify-reports",
  SKILL_CREATOR_ACCOUNT_ID: "0.0.7002",
  SKILL_CREATOR_PRIVATE_KEY: FAKE_CREATOR_KEY,
  PHALA_CLOUD_API_KEY: "phak_FAKEFAKEFAKEFAKE",
  REDPILL_API_KEY: "sk-FAKEREDPILLFAKE",
  FAUCET_ACCOUNT_ID: "0.0.7006",
  FAUCET_PRIVATE_KEY: FAKE_FAUCET_KEY,
  DEMO_RUNNER_ACCOUNT_ID: "0.0.7007",
  DEMO_RUNNER_PRIVATE_KEY: FAKE_DEMO_KEY,
  DEMO_RUNNER_MACHINE_URL: "https://machine.example",
  SITE_DOMAIN: "site.example",
  API_SITE_URL: "https://site.example",
  API_DEMO_OWNER: "0.0.7008",
  ATTACKER_SITE_ORIGINS: "https://site.example",
};
const SECRETS = [FAKE_PLATFORM_KEY, FAKE_DEPLOYER_KEY, FAKE_OPERATOR_KEY, FAKE_MACHINE_VERIFIER_KEY, FAKE_VERIFIER_KEY, FAKE_CREATOR_KEY, FAKE_FAUCET_KEY, FAKE_DEMO_KEY];
const KEY_OF: Record<string, string> = { "0.0.7001": FAKE_PLATFORM_KEY, "0.0.7002": FAKE_CREATOR_KEY, "0.0.7003": FAKE_VERIFIER_KEY, "0.0.7004": FAKE_DEPLOYER_KEY, "0.0.7005": FAKE_OPERATOR_KEY, "0.0.7006": FAKE_FAUCET_KEY, "0.0.7007": FAKE_DEMO_KEY, "0.0.7008": FAKE_CREATOR_KEY };

type World = { chainIds?: Record<string, number>; keys?: Record<string, string>; notAssociated?: string[]; missingAccounts?: string[]; hbar?: Record<string, number>; noAlias?: string[] };

/** A fake testnet: JSON-RPC relays by URL, the mirror node by path. Nothing leaves the process. */
function fakeFetch(world: World = {}) {
  return async (url: string, init?: RequestInit): Promise<Response> => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (init?.method === "POST") {
      const req = JSON.parse(String(init.body)) as { id: number };
      const chainId = world.chainIds?.[url] ?? 296;
      return json({ jsonrpc: "2.0", id: req.id, result: `0x${chainId.toString(16)}` });
    }
    const path = url.replace("https://mirror.example", "");
    if (path === "/api/v1/tokens/0.0.429274") return json({ token_id: "0.0.429274", symbol: "USDC", name: "USD Coin", decimals: "6" });
    const acc = /^\/api\/v1\/accounts\/(0\.0\.\d+)(\/tokens)?/.exec(path);
    if (acc) {
      const id = acc[1]!;
      if (world.missingAccounts?.includes(id)) return json({ _status: { messages: [{ message: "Not found" }] } }, 404);
      if (acc[2]) return json({ tokens: world.notAssociated?.includes(id) ? [] : [{ token_id: "0.0.429274", balance: 25_000_000 }], links: { next: null } });
      const key = world.keys?.[id] ?? KEY_OF[id]!;
      const loaded = readPrivateKey({ K: key }, "K")!;
      // no alias: the mirror node shows the long-zero address of the account
      const evm = world.noAlias?.includes(id) ? `0x${Number(id.split(".")[2]).toString(16).padStart(40, "0")}` : loaded.evmAddress;
      return json({ account: id, deleted: false, key: { _type: "ECDSA_SECP256K1", key: loaded.publicKey }, evm_address: evm, max_automatic_token_associations: 0, balance: { balance: (world.hbar?.[id] ?? 1000) * 1e8, tokens: [] } });
    }
    return json({}, 404);
  };
}

async function run(env: Record<string, string>, world: World = {}, args: string[] = [], deploymentsPath?: string) {
  const io = capture();
  const d = deploymentsPath ?? tempDeployments().path;
  const code = await preflightCli(["--deployments", d, ...args], { env, ...io }, { fetch: fakeFetch(world), gitStatusOf: () => "ignored", modeOf: () => 0o600 });
  return { code, text: io.text() };
}

function expectNoValue(text: string): void {
  for (const key of SECRETS) for (const form of keyForms(key)) expect(text).not.toContain(form);
  for (const value of [BACKUP_URL, "FAKEAPIKEY", ENV.PHALA_CLOUD_API_KEY!, ENV.REDPILL_API_KEY!, "relay.example", "mirror.example"]) expect(text).not.toContain(value);
  for (const id of Object.keys(KEY_OF)) expect(text).not.toContain(id);
}

describe("preflight", () => {
  it("everything ready: exit 0, every name 'set', and no value at all in the output", async () => {
    const { code, text } = await run(ENV);
    expect(code).toBe(0);
    expect(text).toContain("PLATFORM_PRIVATE_KEY set");
    expect(text).toContain("HEDERA_JSON_RPC_BACKUP_URL: chain id 296 (Hedera testnet)");
    expect(text).toContain("platform (PLATFORM_ACCOUNT_ID): exists, PLATFORM_PRIVATE_KEY matches its key, EVM address is its key's, 1000 HBAR, 25 USDC (associated)");
    expect(text).toContain("answers; 0.0.429274 is USDC with 6 decimals");
    expect(text).toContain("preflight: 0 blocker(s)");
    expectNoValue(text);
  });

  it("missing settings are named and block", async () => {
    const env = { ...ENV };
    delete env.PLATFORM_PRIVATE_KEY;
    delete env.FAUCET_ACCOUNT_ID;
    const { code, text } = await run(env);
    expect(code).toBe(1);
    expect(text).toContain("BLOCK PLATFORM_PRIVATE_KEY missing");
    expect(text).toContain("BLOCK FAUCET_ACCOUNT_ID missing");
  });

  it("a key that is not the account's, an account that does not exist, too little HBAR", async () => {
    const { code, text } = await run(ENV, { keys: { "0.0.7005": FAKE_PLATFORM_KEY }, missingAccounts: ["0.0.7006"], hbar: { "0.0.7001": 12 } });
    expect(code).toBe(1);
    expect(text).toContain("machine operator (OPERATOR_ID): exists, OPERATOR_KEY does NOT match its key");
    expect(text).toContain("faucet (FAUCET_ACCOUNT_ID): does not exist on Hedera testnet");
    expect(text).toContain("12 HBAR, below 300 HBAR needed");
    expectNoValue(text);
  });

  it("the operator funds 5 machines: 170 HBAR (5 × 25 funding + 5 × 3 admissions + 30 margin); 90 blocks", async () => {
    expect(OPERATOR_MACHINES).toEqual(["gateway", "fleet host", "video-cut", "trapped-demo", "data seller"]);
    expect(OPERATOR_MIN_HBAR).toBe(170n);
    // the funding the admission script sends to each machine is the 25 HBAR counted here
    expect(MACHINE_FUNDING_TINYBARS).toBe(MACHINE_FUNDING_HBAR * 100_000_000n);
    const low = await run(ENV, { hbar: { "0.0.7005": 90 } }, ["--only", "operator"]);
    expect(low.code).toBe(1);
    expect(low.text).toContain("90 HBAR, below 170 HBAR needed");
    expectNoValue(low.text);
    const enough = await run(ENV, { hbar: { "0.0.7005": 170 } }, ["--only", "operator"]);
    expect(enough.text).not.toContain("below 170 HBAR");
  });

  it("an account without an EVM alias blocks: contracts would see its long-zero address, not its key's", async () => {
    const { code, text } = await run(ENV, { noAlias: ["0.0.7002"] });
    expect(code).toBe(1);
    expect(text).toMatch(/BLOCK skill creator \(SKILL_CREATOR_ACCOUNT_ID\): exists, SKILL_CREATOR_PRIVATE_KEY matches its key, EVM address is NOT its key's/);
    expect(text).toContain("create the account with an EVM alias");
    expect(text).toMatch(/ok {4}platform \(PLATFORM_ACCOUNT_ID\): .*EVM address is its key's/);
    expectNoValue(text);
  });

  it("the accounts that receive a split must be associated with Circle USDC", async () => {
    const { code, text } = await run(ENV, { notAssociated: ["0.0.7002", "0.0.7004"] });
    expect(code).toBe(1);
    expect(text).toMatch(/BLOCK skill creator \(SKILL_CREATOR_ACCOUNT_ID\): .*NOT associated with Circle USDC/);
    // the vault deployer receives nothing: not a blocker
    expect(text).toMatch(/ok {4}vault deployer \(VAULT_DEPLOYER_ACCOUNT_ID\): .*not associated with Circle USDC/);
  });

  it("a relay on another chain blocks (and is named by its setting, never its URL)", async () => {
    const { code, text } = await run(ENV, { chainIds: { [BACKUP_URL]: 295 } });
    expect(code).toBe(1);
    expect(text).toContain("BLOCK HEDERA_JSON_RPC_BACKUP_URL: chain id 295, not Hedera testnet (296)");
    expectNoValue(text);
  });

  it("refuses mainnet settings", async () => {
    const { code, text } = await run({ ...ENV, HEDERA_NETWORK: "mainnet", MIRROR_NODE_URL: "https://mainnet.mirrornode.hedera.com" }, {}, ["--only", "network"]);
    expect(code).toBe(1);
    expect(text).toContain("HEDERA_NETWORK is not testnet");
    expect(text).toContain("MIRROR_NODE_URL is not an https testnet mirror node");
  });

  it("the deployments file: absent is fine before step 1; a changed external block blocks", async () => {
    const absent = await run(ENV, {}, ["--only", "network"], "/nonexistent/hedera-testnet.json");
    expect(absent.code).toBe(0);
    expect(absent.text).toContain("not deployed yet (fine before the contracts step)");
    const changed = tempDeployments((doc) => (doc.external.usdc.tokenId = "0.0.456858"));
    const bad = await run(ENV, {}, ["--only", "network"], changed.path);
    expect(bad.code).toBe(1);
    expect(bad.text).toContain("the external block differs from the fixed testnet constants: external.usdc.tokenId");
  });

  it("an env file tracked by git blocks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ops-env-"));
    const file = join(dir, ".env");
    writeFileSync(file, Object.entries(ENV).map(([k, v]) => `${k}=${v}`).join("\n"));
    const io = capture();
    const code = await preflightCli(["--dotenv", file, "--only", "network", "--deployments", tempDeployments().path], { env: {}, ...io }, { fetch: fakeFetch(), gitStatusOf: () => "tracked", modeOf: () => 0o644 });
    expect(code).toBe(1);
    expect(io.text()).toContain("is tracked by git");
    expect(io.text()).toContain("readable by other users (chmod 600)");
  });

  it("the script itself, from an env file, with every endpoint unreachable: blocks, prints no value", () => {
    const dir = mkdtempSync(join(tmpdir(), "ops-env-"));
    const file = join(dir, ".env");
    const unreachable = { HEDERA_JSON_RPC_URL: "https://127.0.0.1:9/", HEDERA_JSON_RPC_BACKUP_URL: "https://127.0.0.1:9/FAKEAPIKEYFAKEAPIKEY0123", HEDERA_JSON_RPC_LAST_RESORT_URL: "https://127.0.0.1:9/", MIRROR_NODE_URL: "https://127.0.0.1:9" };
    writeFileSync(file, `# fake values only\n${Object.entries({ ...ENV, ...unreachable }).map(([k, v]) => `${k}="${v}"`).join("\n")}\n`);
    let out = "";
    try {
      execFileSync(process.execPath, [join(REPO_ROOT, "ops/scripts/preflight.ts"), "--dotenv", file, "--deployments", "/nonexistent.json"], { env: { PATH: process.env.PATH ?? "" }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      out = String((error as { stdout?: string }).stdout ?? "");
      expect((error as { status?: number }).status).toBe(1);
    }
    expect(out).toContain("BLOCK HEDERA_JSON_RPC_URL: no answer");
    expect(out).toContain("PLATFORM_PRIVATE_KEY set");
    for (const key of SECRETS) for (const form of keyForms(key)) expect(out).not.toContain(form);
    expect(out).not.toContain("FAKEAPIKEY");
  });
});

describe("preflight, what the literal runbook run found (docs/rehearsal.md § 7)", () => {
  it("a forge-read key without 0x blocks (vm.envUint refuses it); other keys are accepted in either form", async () => {
    const bare = { ...ENV, PLATFORM_PRIVATE_KEY: FAKE_PLATFORM_KEY.slice(2), OPERATOR_KEY: FAKE_OPERATOR_KEY.slice(2) };
    const { code, text } = await run(bare, {}, ["--only", "network,platform,operator"]);
    expect(code).toBe(1);
    expect(text).toContain("BLOCK PLATFORM_PRIVATE_KEY has no 0x prefix");
    expect(text).not.toContain("OPERATOR_KEY has no 0x prefix");
    expect(text).toContain("machine operator (OPERATOR_ID): exists, OPERATOR_KEY matches its key");
    expectNoValue(text);
  });

  it("step 1 passes before the site domain is chosen: VERIFIER_REPORT_BASE_URL is optional here (the verifier refuses without it at step 8)", async () => {
    const env = { ...ENV };
    delete env.VERIFIER_REPORT_BASE_URL;
    const { code, text } = await run(env, {}, ["--only", "network,platform,vault-deployer,operator,machine-verifier,skill-verifier,creator"]);
    expect(code, text).toBe(0);
    expect(text).toContain("info  VERIFIER_REPORT_BASE_URL not set (optional)");
  });

  it("the guarded local mode: the local relay only (298), the local USDC stand-in, the local deployments file; never a remote URL", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ops-preflight-local-"));
    const external = join(dir, "external.json");
    writeFileSync(external, JSON.stringify({ usdc: { tokenId: "0.0.1038", address: "0x000000000000000000000000000000000000040e", decimals: 6 } }));
    const local = tempDeployments((doc) => {
      doc.network = "hedera-local";
      doc.chainId = 298;
      doc.external.usdc = { tokenId: "0.0.1038", address: "0x000000000000000000000000000000000000040e", decimals: 6 };
    });
    const asked: string[] = [];
    const fetchLocal = async (url: string, init?: RequestInit): Promise<Response> => {
      asked.push(url);
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      if (init?.method === "POST") return json({ jsonrpc: "2.0", id: (JSON.parse(String(init.body)) as { id: number }).id, result: "0x12a" });
      if (url.endsWith("/api/v1/tokens/0.0.1038")) return json({ token_id: "0.0.1038", symbol: "USDC", decimals: "6" });
      const acc = /\/api\/v1\/accounts\/(0\.0\.\d+)(\/tokens)?/.exec(url);
      if (acc?.[2]) return json({ tokens: [{ token_id: "0.0.1038", balance: 1_000_000 }] });
      if (acc) {
        const loaded = readPrivateKey({ K: FAKE_PLATFORM_KEY }, "K")!;
        return json({ account: acc[1], key: { _type: "ECDSA_SECP256K1", key: loaded.publicKey }, evm_address: loaded.evmAddress, balance: { balance: 1000e8 } });
      }
      return new Response("{}", { status: 404 });
    };
    const env = {
      HEDERA_LOCAL_REHEARSAL: "1",
      HEDERA_NETWORK: "local",
      HEDERA_JSON_RPC_URL: "http://127.0.0.1:7546",
      HEDERA_JSON_RPC_LAST_RESORT_URL: "https://last.example/",
      MIRROR_NODE_URL: "http://127.0.0.1:5551",
      REHEARSAL_EXTERNAL_FILE: external,
      PLATFORM_ACCOUNT_ID: "0.0.1012",
      PLATFORM_PRIVATE_KEY: FAKE_PLATFORM_KEY,
    };
    for (const deployments of [local.path, join(dir, "not-yet.json")]) {
      const io = capture();
      const code = await preflightCli(["--deployments", deployments, "--only", "network,platform"], { env, ...io }, { fetch: fetchLocal, gitStatusOf: () => "ignored", modeOf: () => 0o600 });
      const text = io.text();
      expect(code, text).toBe(0);
      expect(text).toContain("preflight (LOCAL Hedera network, rehearsal)");
      expect(text).toContain("HEDERA_JSON_RPC_URL: chain id 298 (the local network)");
      expect(text).toContain("answers; 0.0.1038 is USDC with 6 decimals (the local stand-in)");
      expect(text).toContain("platform (PLATFORM_ACCOUNT_ID): exists, PLATFORM_PRIVATE_KEY matches its key, EVM address is its key's, 1000 HBAR, 1 USDC (associated)");
    }
    expect(asked.every((u) => u.startsWith("http://127.0.0.1:"))).toBe(true);
    // a testnet deployments file is refused in the local mode
    const io = capture();
    expect(await preflightCli(["--deployments", tempDeployments().path, "--only", "network"], { env, ...io }, { fetch: fetchLocal, gitStatusOf: () => "ignored", modeOf: () => 0o600 })).toBe(1);
    expect(io.text()).toContain("not for the local network");
    // the local relay answering testnet's chain id (a tunnel) blocks
    const io2 = capture();
    const tunnel = async (url: string, init?: RequestInit) => (init?.method === "POST" ? new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x128" })) : fetchLocal(url, init));
    expect(await preflightCli(["--deployments", local.path, "--only", "network"], { env, ...io2 }, { fetch: tunnel, gitStatusOf: () => "ignored", modeOf: () => 0o600 })).toBe(1);
    expect(io2.text()).toContain("chain id 296, not the local network (298)");
  });
});
