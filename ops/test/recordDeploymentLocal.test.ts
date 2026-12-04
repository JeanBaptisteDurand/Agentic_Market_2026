/**
 * The recorder's guarded local mode (docs/rehearsal.md): HEDERA_LOCAL_REHEARSAL=1 AND a mirror
 * node on 127.0.0.1, the chain 298 broadcast, `hedera-local.json`, never into deployments/.
 * Run as a real node process, offline (RECORD_OFFLINE=1): no network call.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPO_ROOT } from "./helpers.ts";

const script = join(REPO_ROOT, "contracts/script/record-deployment.mjs");
const LOCAL = { HEDERA_LOCAL_REHEARSAL: "1", MIRROR_NODE_URL: "http://127.0.0.1:5551", RECORD_OFFLINE: "1" };

const created: string[] = [];
afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * Each test reads its broadcasts from a temporary folder (RECORD_BROADCAST_DIR), never from the
 * repository's contracts/broadcast: two test runs in one checkout, or a real local rehearsal's
 * broadcast there, made these tests fail ("a real local broadcast is there").
 */
let broadcastRoot = "";
beforeEach(() => {
  broadcastRoot = mkdtempSync(join(tmpdir(), "record-broadcast-"));
  created.push(broadcastRoot);
});
const broadcastDir = (chain: number) => join(broadcastRoot, "DeployPlatform.s.sol", String(chain));

function record(env: Record<string, string>, job = "platform") {
  const run = spawnSync(process.execPath, [script, job], { encoding: "utf8", env: { PATH: process.env["PATH"] ?? "", RECORD_BROADCAST_DIR: broadcastRoot, ...env }, timeout: 30_000 });
  return { code: run.status, text: `${run.stdout}${run.stderr}` };
}

/** A fake chain-298 broadcast of DeployPlatform (as forge writes it), in this test's folder. */
function fakeLocalBroadcast(): void {
  const dir = broadcastDir(298);
  mkdirSync(dir, { recursive: true });
  const tx = (name: string, n: number) => ({ transactionType: "CREATE", contractName: name, contractAddress: `0x${n.toString(16).padStart(40, "0")}`, hash: `0x${n.toString(16).padStart(64, "0")}` });
  writeFileSync(join(dir, "run-latest.json"), JSON.stringify({ chain: 298, timestamp: Date.now(), transactions: [tx("EnclaveRegistry", 0x401), tx("SkillRegistry", 0x402), tx("ReceiptVotes", 0x403)], receipts: [] }));
}

function externalFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "record-local-"));
  created.push(dir);
  const file = join(dir, "external.json");
  writeFileSync(file, JSON.stringify({ usdc: { tokenId: "0.0.1030", address: "0x0000000000000000000000000000000000000406", decimals: 6 } }));
  return file;
}

describe("the deployment recorder's local rehearsal mode", () => {
  it("writes hedera-local.json (network hedera-local, chain 298) from the chain 298 broadcast, with the local external block", { timeout: 60_000 }, () => {
    fakeLocalBroadcast();
    const out = mkdtempSync(join(tmpdir(), "record-out-"));
    created.push(out);
    const r = record({ ...LOCAL, DEPLOYMENTS_DIR: out, REHEARSAL_EXTERNAL_FILE: externalFile() });
    expect(r.code, r.text).toBe(0);
    const doc = JSON.parse(readFileSync(join(out, "hedera-local.json"), "utf8"));
    expect(doc.network).toBe("hedera-local");
    expect(doc.chainId).toBe(298);
    expect(doc.contracts.EnclaveRegistry.address).toBe("0x0000000000000000000000000000000000000401");
    expect(doc.external.usdc.tokenId).toBe("0.0.1030");
    expect(existsSync(join(out, "hedera-testnet.json"))).toBe(false);
  });

  it("refuses a mirror node that is not on this machine, the repository's deployments/ folder, and a missing external block", { timeout: 60_000 }, () => {
    for (const mirror of ["https://testnet.mirrornode.hedera.com", "http://127.0.0.1:5551@remote.example", "http://localhost.example:5551"]) {
      const r = record({ ...LOCAL, MIRROR_NODE_URL: mirror });
      expect(r.code, mirror).toBe(1);
      expect(r.text).toContain("needs MIRROR_NODE_URL on 127.0.0.1");
    }
    const intoRepo = record({ ...LOCAL, DEPLOYMENTS_DIR: join(REPO_ROOT, "deployments") });
    expect(intoRepo.code).toBe(1);
    expect(intoRepo.text).toContain("never writes into deployments/");
    fakeLocalBroadcast();
    const out = mkdtempSync(join(tmpdir(), "record-out-"));
    created.push(out);
    const noExternal = record({ ...LOCAL, DEPLOYMENTS_DIR: out });
    expect(noExternal.code).toBe(1);
    expect(noExternal.text).toContain("REHEARSAL_EXTERNAL_FILE");
  });

  it("without the setting, a local mirror node is a testnet run: it reads the chain 296 broadcast only", { timeout: 60_000 }, () => {
    fakeLocalBroadcast();
    const out = mkdtempSync(join(tmpdir(), "record-out-"));
    created.push(out);
    const r = record({ MIRROR_NODE_URL: "http://127.0.0.1:5551", RECORD_OFFLINE: "1", DEPLOYMENTS_DIR: out });
    expect(r.code).toBe(1);
    expect(r.text).toContain("/296/");
    expect(existsSync(join(out, "hedera-local.json"))).toBe(false);
  });
});
