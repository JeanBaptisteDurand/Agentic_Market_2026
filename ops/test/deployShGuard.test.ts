/**
 * `contracts/script/deploy.sh`'s network guard, run as a real bash process with a fake `cast` (it
 * prints the chain id the test chooses) and a fake `forge` (it notes that it was called, then
 * stops the script): chain 298 only with HEDERA_LOCAL_REHEARSAL=1 AND both URLs on this machine;
 * otherwise chain 296 only. No network call, no real key (a throw-away one).
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { FAKE_PLATFORM_KEY, REPO_ROOT } from "./helpers.ts";

const dir = mkdtempSync(join(tmpdir(), "deploy-sh-guard-"));
const fakeCast = join(dir, "cast");
const fakeForge = join(dir, "forge");
const marker = join(dir, "forge-called");
writeFileSync(fakeCast, '#!/usr/bin/env bash\necho "$FAKE_CHAIN_ID"\n');
// the fake forge stops the script after the guard (set -e): the recorder never runs
writeFileSync(fakeForge, `#!/usr/bin/env bash\ntouch "${marker}"\nexit 7\n`);
chmodSync(fakeCast, 0o755);
chmodSync(fakeForge, 0o755);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const LOCAL_URLS = { HEDERA_JSON_RPC_URL: "http://127.0.0.1:7546", MIRROR_NODE_URL: "http://127.0.0.1:5551" };

function deploy(env: Record<string, string>): { code: number | null; text: string; forgeCalled: boolean } {
  rmSync(marker, { force: true });
  const run = spawnSync("bash", [join(REPO_ROOT, "contracts/script/deploy.sh"), "platform"], {
    encoding: "utf8",
    env: { PATH: process.env["PATH"] ?? "", HOME: dir, CAST: fakeCast, FORGE: fakeForge, PLATFORM_PRIVATE_KEY: FAKE_PLATFORM_KEY, ...env },
    timeout: 30_000,
  });
  return { code: run.status, text: `${run.stdout}${run.stderr}`, forgeCalled: existsSync(marker) };
}

describe("deploy.sh network guard", () => {
  it("allows chain 298 with the setting and both URLs on this machine (forge is called)", () => {
    for (const urls of [LOCAL_URLS, { HEDERA_JSON_RPC_URL: "http://localhost:7546/", MIRROR_NODE_URL: "http://[::1]:5551" }]) {
      const r = deploy({ HEDERA_LOCAL_REHEARSAL: "1", FAKE_CHAIN_ID: "298", ...urls });
      expect(r.forgeCalled, r.text).toBe(true);
      expect(r.text).toContain("LOCAL REHEARSAL");
    }
  });

  it("refuses the local mode with a remote, look-alike or userinfo URL, a missing mirror node, or another chain (forge never called)", () => {
    const cases: Array<Record<string, string>> = [
      { ...LOCAL_URLS, HEDERA_JSON_RPC_URL: "https://testnet.hashio.io/api" },
      { ...LOCAL_URLS, HEDERA_JSON_RPC_URL: "http://127.0.0.1:1@relay.example" },
      { ...LOCAL_URLS, HEDERA_JSON_RPC_URL: "http://127.0.0.1.nip.io:7546" },
      { ...LOCAL_URLS, HEDERA_JSON_RPC_URL: "http://localhost.attacker.example:7546" },
      { ...LOCAL_URLS, MIRROR_NODE_URL: "https://testnet.mirrornode.hedera.com" },
      { HEDERA_JSON_RPC_URL: LOCAL_URLS.HEDERA_JSON_RPC_URL },
    ];
    for (const urls of cases) {
      const r = deploy({ HEDERA_LOCAL_REHEARSAL: "1", FAKE_CHAIN_ID: "298", ...urls });
      expect(r.code, JSON.stringify(urls)).toBe(1);
      expect(r.forgeCalled, JSON.stringify(urls)).toBe(false);
      expect(r.text).toContain("refused: the local rehearsal needs chain id 298");
    }
    // the setting with local URLs but a relay answering testnet or mainnet: refused too
    for (const chain of ["296", "295"]) {
      const r = deploy({ HEDERA_LOCAL_REHEARSAL: "1", FAKE_CHAIN_ID: chain, ...LOCAL_URLS });
      expect(r.forgeCalled).toBe(false);
      expect(r.code).toBe(1);
    }
  });

  it("without the setting: chain 296 only (298 and 295 refused)", () => {
    expect(deploy({ FAKE_CHAIN_ID: "296", ...LOCAL_URLS }).forgeCalled).toBe(true);
    for (const chain of ["298", "295"]) {
      const r = deploy({ FAKE_CHAIN_ID: chain, ...LOCAL_URLS });
      expect(r.forgeCalled).toBe(false);
      expect(r.text).toContain(`answers chain id ${chain}, not Hedera testnet (296)`);
    }
    // a setting other than 1 is not the local mode
    expect(deploy({ HEDERA_LOCAL_REHEARSAL: "true", FAKE_CHAIN_ID: "298", ...LOCAL_URLS }).forgeCalled).toBe(false);
  });
});
