/**
 * The strict site check stays on this machine (docs/rehearsal.md § 8): `site-check.sh` always runs
 * `web/scripts/check-site.ts` in strict mode with `chromium-local.sh` as its browser, and that wrapper
 * always ends the Chromium command with the resolver rule that refuses every name but this machine's
 * (the site's policy lets the Proofs page call the public testnet relays). Real bash processes, a fake
 * Chromium and a fake `node` that note what they were given; no browser, no network.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { REPO_ROOT } from "../../test/helpers.ts";

const RULE = "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1";
const root = mkdtempSync(join(tmpdir(), "site-check-sh-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const bin = join(root, "bin");
mkdirSync(bin);
const notes = join(root, "notes");
// a fake Chromium: one argument per line
const chromium = join(root, "fake-chromium");
writeFileSync(chromium, `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > "${notes}.chromium"\n`);
// a fake node: what check-site.ts would be run with
writeFileSync(join(bin, "node"), `#!/usr/bin/env bash\nprintf 'SITE_URL=%s\\nSTRICT=%s\\nCHROME_PATH=%s\\nREHEARSAL_CHROMIUM=%s\\nARGS=%s\\n' "$SITE_URL" "$STRICT" "$CHROME_PATH" "$REHEARSAL_CHROMIUM" "$*" > "${notes}.node"\n`);
chmodSync(chromium, 0o755);
chmodSync(join(bin, "node"), 0o755);

function run(script: string, args: string[], env: Record<string, string>) {
  return spawnSync("bash", [join(REPO_ROOT, "ops/rehearsal", script), ...args], { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin`, ...env }, timeout: 20_000 });
}

describe("chromium-local.sh: the browser of the local site check cannot resolve a remote name", () => {
  it("passes Playwright's arguments through and ends with the resolver rule (the last value of a switch wins)", () => {
    const r = run("chromium-local.sh", ["--headless", "--host-resolver-rules=MAP * 1.2.3.4", "about:blank"], { REHEARSAL_CHROMIUM: chromium });
    expect(r.status, r.stderr).toBe(0);
    const argv = readFileSync(`${notes}.chromium`, "utf8").split("\n").filter(Boolean);
    expect(argv).toEqual(["--headless", "--host-resolver-rules=MAP * 1.2.3.4", "about:blank", RULE]);
  });

  it("refuses to start without a real Chromium", () => {
    expect(run("chromium-local.sh", [], {}).status).toBe(2);
    expect(run("chromium-local.sh", [], { REHEARSAL_CHROMIUM: join(root, "none") }).status).toBe(2);
  });
});

describe("site-check.sh: strict mode, the wrapper as browser, a site on this machine only", () => {
  const tools = join(root, "tools");
  mkdirSync(tools);

  it("runs check-site.ts in strict mode against 127.0.0.1:18150 with chromium-local.sh as CHROME_PATH", () => {
    const r = run("site-check.sh", [join(root, "shots")], { SITE_CHECK_TOOLS: tools, REHEARSAL_CHROMIUM: chromium });
    expect(r.status, r.stderr).toBe(0);
    const seen = readFileSync(`${notes}.node`, "utf8");
    expect(seen).toContain("SITE_URL=http://127.0.0.1:18150\n");
    expect(seen).toContain("STRICT=1\n");
    expect(seen).toContain(`CHROME_PATH=${join(REPO_ROOT, "ops/rehearsal/chromium-local.sh")}\n`);
    expect(seen).toContain(`REHEARSAL_CHROMIUM=${chromium}\n`);
    expect(seen).toContain(`ARGS=${join(REPO_ROOT, "web/scripts/check-site.ts")} ${join(root, "shots")}\n`);
  });

  it("refuses a site that is not on this machine, a CHROME_PATH of its own, and a missing tools folder", () => {
    for (const site of ["https://sealcell.example", "http://127.0.0.1.example.com:80", "http://10.0.0.2:18150"]) {
      expect(run("site-check.sh", [join(root, "shots")], { SITE_CHECK_TOOLS: tools, REHEARSAL_CHROMIUM: chromium, SITE_URL: site }).status, site).toBe(2);
    }
    expect(run("site-check.sh", [join(root, "shots")], { SITE_CHECK_TOOLS: tools, REHEARSAL_CHROMIUM: chromium, CHROME_PATH: chromium }).status).toBe(2);
    expect(run("site-check.sh", [join(root, "shots")], { REHEARSAL_CHROMIUM: chromium }).status).toBe(2);
    expect(run("site-check.sh", [], { SITE_CHECK_TOOLS: tools, REHEARSAL_CHROMIUM: chromium }).status).toBe(2);
  });
});
