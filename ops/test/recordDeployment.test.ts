/**
 * contracts/script/record-deployment.mjs reads the mirror node from MIRROR_NODE_URL (the name every
 * other script and service reads), else the old HEDERA_MIRROR_NODE_URL, and refuses a mainnet one
 * before reading anything. Run as a real node process, offline: it stops before any call.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "./helpers.ts";

const script = join(REPO_ROOT, "contracts/script/record-deployment.mjs");
const KEYED = "https://mainnet.mirror.example/v1/FAKEMIRRORKEY0123";

function record(env: Record<string, string>) {
  const run = spawnSync(process.execPath, [script], { encoding: "utf8", env: { PATH: process.env["PATH"] ?? "", DEPLOYMENTS_DIR: mkdtempSync(join(tmpdir(), "record-")), ...env }, timeout: 30_000 });
  return { code: run.status, text: `${run.stdout}${run.stderr}` };
}

describe("the deployment recorder's mirror node", () => {
  it("MIRROR_NODE_URL comes first: a testnet one passes the check (then the usage line, no job given)", { timeout: 60_000 }, () => {
    const r = record({ MIRROR_NODE_URL: "https://testnet.mirrornode.hedera.com", HEDERA_MIRROR_NODE_URL: KEYED });
    expect(r.code).toBe(2);
    expect(r.text).toContain("usage: node script/record-deployment.mjs");
  });

  it("refuses a mainnet mirror node, from either name, without printing it", { timeout: 60_000 }, () => {
    const cases: Array<Record<string, string>> = [{ MIRROR_NODE_URL: KEYED }, { HEDERA_MIRROR_NODE_URL: KEYED }, { MIRROR_NODE_URL: KEYED, HEDERA_MIRROR_NODE_URL: "https://testnet.mirrornode.hedera.com" }, { MIRROR_NODE_URL: "not a url" }, { MIRROR_NODE_URL: "https://a b.testnet/FAKEMIRRORKEY0123" }, { HEDERA_MIRROR_NODE_URL: "http://[bad/FAKEMIRRORKEY0123" }];
    for (const env of cases) {
      const r = record(env);
      expect(r.code).toBe(1);
      expect(r.text).toContain("is not a Hedera testnet mirror node");
      expect(r.text).not.toContain("FAKEMIRRORKEY");
      expect(r.text).not.toContain("TypeError");
    }
  });

  it("the old name alone still works (fallback), and so does no setting (the public testnet mirror node)", { timeout: 60_000 }, () => {
    expect(record({ HEDERA_MIRROR_NODE_URL: "https://testnet.mirrornode.hedera.com" }).code).toBe(2);
    expect(record({}).code).toBe(2);
  });
});
