/**
 * The literal runbook run's helpers (docs/rehearsal.md § 7), offline: the relay wait is bounded, the throwaway
 * clone guard, the local `.env` written from `.env.example`, and the preload's refusal outside the local mode.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT, requireLocalNetwork } from "../src/env.ts";
import { fillEnvExample, isThrowawayCheckout, localEnvValues, runbookEnvPath, writeLocalEnv, writeRunbookDeployments } from "../src/runbookEnv.ts";
import type { LocalAccount, Role } from "../src/accounts.ts";
import { ROLES } from "../src/accounts.ts";

const LOCAL = { HEDERA_LOCAL_REHEARSAL: "1", HEDERA_JSON_RPC_URL: "http://127.0.0.1:7546", MIRROR_NODE_URL: "http://127.0.0.1:5551" };

describe("requireLocalNetwork waits for the relay, within a deadline", () => {
  it("asks again while the relay does not answer, then accepts 298", async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      if (calls < 4) throw new Error("ECONNREFUSED");
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x12a" }));
    }) as unknown as typeof fetch;
    await expect(requireLocalNetwork(LOCAL, { fetch: fetchFn, intervalMs: 1, deadlineMs: 5_000 })).resolves.toMatchObject({ chainId: 298 });
    expect(calls).toBe(4);
  });

  it("gives up at the deadline with the last error, and refuses another chain at once", async () => {
    let t = 0;
    const down = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    await expect(requireLocalNetwork(LOCAL, { fetch: down, intervalMs: 1, deadlineMs: 10, now: () => (t += 4) })).rejects.toThrow(/ECONNREFUSED/);
    // a relay that answers but has no chain id yet is asked again; a tunnel to testnet (296) is refused without waiting
    let asked = 0;
    const tunnel = (async () => {
      asked++;
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x128" }));
    }) as unknown as typeof fetch;
    await expect(requireLocalNetwork(LOCAL, { fetch: tunnel, intervalMs: 1, deadlineMs: 5_000 })).rejects.toThrow(/not the local network/);
    expect(asked).toBe(1);
  });
});

describe("runbook-env (a throwaway clone's .env)", () => {
  it("writes only under the system's temporary folder, never in this checkout", () => {
    expect(isThrowawayCheckout(mkdtempSync(join(tmpdir(), "r3-clone-")))).toBe(true);
    expect(isThrowawayCheckout(REPO_ROOT, "/nonexistent-temp")).toBe(REPO_ROOT.startsWith("/private/tmp/") || REPO_ROOT.startsWith("/tmp/"));
    expect(isThrowawayCheckout("/Users/someone/repo")).toBe(false);
    expect(isThrowawayCheckout("/tmpfoo/repo")).toBe(false);
  });

  it("refuses a checkout outside the temporary folder and an existing .env, and writes a new one with mode 0600, never over another", () => {
    expect(() => runbookEnvPath("/Users/someone/repo")).toThrow(/throwaway clone/);
    const clone = mkdtempSync(join(tmpdir(), "r3-env-"));
    const envPath = runbookEnvPath(clone);
    expect(envPath).toBe(join(clone, ".env"));
    expect(existsSync(envPath)).toBe(false);
    writeLocalEnv(envPath, "A=1\n");
    expect(statSync(envPath).mode & 0o777).toBe(0o600);
    // a second run is refused before anything is created, and a racing write does not overwrite
    expect(() => runbookEnvPath(clone)).toThrow(/never overwritten/);
    expect(() => writeLocalEnv(envPath, "A=2\n")).toThrow(/EEXIST/);
    expect(readFileSync(envPath, "utf8")).toBe("A=1\n");
  });

  it("runbook-deployments refuses outside a throwaway clone and a source that is not hedera-local/298, writing nothing", () => {
    const work = mkdtempSync(join(tmpdir(), "r3-dep-"));
    const local = join(work, "hedera-local.json");
    writeFileSync(local, JSON.stringify({ network: "hedera-local", chainId: 298, contracts: {} }));
    expect(() => writeRunbookDeployments("/Users/someone/repo", local)).toThrow(/throwaway clone/);
    expect(existsSync("/Users/someone/repo/deployments/hedera-testnet.json")).toBe(false);
    const clone = join(work, "clone");
    mkdirSync(join(clone, "deployments"), { recursive: true });
    const target = join(clone, "deployments", "hedera-testnet.json");
    for (const bad of [{ network: "hedera-testnet", chainId: 296 }, { network: "hedera-local", chainId: 296 }, { network: "hedera-mainnet", chainId: 295 }]) {
      const file = join(work, `bad-${bad.chainId}-${bad.network}.json`);
      writeFileSync(file, JSON.stringify(bad));
      expect(() => writeRunbookDeployments(clone, file)).toThrow(/not the local network's file/);
      expect(existsSync(target)).toBe(false);
    }
    expect(writeRunbookDeployments(clone, local)).toBe(target);
    expect(JSON.parse(readFileSync(target, "utf8"))).toMatchObject({ network: "hedera-testnet", chainId: 296, contracts: {} });
  });

  it("fills .env.example line by line: local network settings, the development accounts' keys as 0x + 64 hex, every comment kept", () => {
    const account = (role: string, n: number): LocalAccount => ({ role, accountId: `0.0.${1000 + n}`, evmAddress: `0x${n.toString(16).padStart(40, "0")}`, key: null as never, keyHex: `0x${n.toString(16).padStart(2, "0").repeat(32)}` });
    const accounts = Object.fromEntries(ROLES.map((r, i) => [r, account(r, i + 1)])) as Record<Role, LocalAccount>;
    const extra = { faucet: account("faucet", 20), demoRunner: account("demoRunner", 21), hol: account("hol", 22) };
    const example = readFileSync(join(REPO_ROOT, ".env.example"), "utf8");
    const text = fillEnvExample(example, localEnvValues({ accounts, extra }), { HEDERA_LOCAL_REHEARSAL: "1" });
    // every comment of the example is still there, in order
    const comments = (t: string) => t.split("\n").filter((l) => l.startsWith("#"));
    expect(comments(text).slice(0, comments(example).length)).toEqual(comments(example));
    expect(text).toMatch(/^HEDERA_NETWORK=local$/m);
    expect(text).toMatch(/^HEDERA_JSON_RPC_URL=http:\/\/127\.0\.0\.1:7546$/m);
    expect(text).toMatch(/^HEDERA_JSON_RPC_LAST_RESORT_URL=http:\/\/127\.0\.0\.1:7546$/m);
    expect(text).toMatch(/^HEDERA_JSON_RPC_BACKUP_URL=$/m);
    expect(text).toMatch(/^PLATFORM_PRIVATE_KEY=0x[0-9a-f]{64}$/m);
    expect(text).toMatch(/^HEDERA_LOCAL_REHEARSAL=1$/m);
    // no remote URL is left in a setting the scripts read for the network
    for (const name of ["HEDERA_JSON_RPC_URL", "HEDERA_JSON_RPC_LAST_RESORT_URL", "MIRROR_NODE_URL", "HEDERA_MIRROR_NODE_URL"]) {
      expect(new RegExp(`^${name}=http://127\\.0\\.0\\.1:`, "m").test(text), name).toBe(true);
    }
    expect(() => fillEnvExample("A=1\n", { B: "2" }, {})).toThrow(/no line for B/);
  });
});

describe("the preload (a runbook command on the local network)", () => {
  it("refuses to load outside the guarded local mode: the command does not start", () => {
    const preload = join(REPO_ROOT, "ops/rehearsal/src/preload.ts");
    const env = { PATH: process.env["PATH"] ?? "", HOME: process.env["HOME"] ?? "" };
    const off = spawnSync(process.execPath, ["--import", preload, "-e", "console.log('ran')"], { env, encoding: "utf8", timeout: 30_000 });
    expect(off.status).toBe(3);
    expect(off.stdout).not.toContain("ran");
    expect(off.stderr).toContain("HEDERA_LOCAL_REHEARSAL=1 is not set");
    const remote = spawnSync(process.execPath, ["--import", preload, "-e", "console.log('ran')"], { env: { ...env, ...LOCAL, HEDERA_JSON_RPC_URL: "https://testnet.hashio.io/api" }, encoding: "utf8", timeout: 30_000 });
    expect(remote.status).toBe(3);
    expect(remote.stderr).toContain("not on this machine");
    const noStandIns = spawnSync(process.execPath, ["--import", preload, "-e", "console.log('ran')"], { env: { ...env, ...LOCAL, REHEARSAL_STANDINS_FILE: join(tmpdir(), "no-such-stand-ins.json") }, encoding: "utf8", timeout: 30_000 });
    expect(noStandIns.status).toBe(3);
    expect(noStandIns.stderr).toContain("no stand-ins");
  }, 60_000);
});
