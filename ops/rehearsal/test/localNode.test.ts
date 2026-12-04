/**
 * `ops/rehearsal/local-node.sh start`, run as a real bash process against a fake tool (its
 * `build/index.js` notes each call and says, per start, whether "its" relay will answer), a fake
 * `docker` (an engine that runs, no other container) and a fake `curl` (it answers the chain id
 * the fake tool left). A start is good only when the relay answers chain 298: the tool's exit code
 * alone is not enough (it once printed "TERMINATED due to docker's misconfiguration" and exited 0).
 * No Docker, no network, nothing outside a temporary folder.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { REPO_ROOT } from "../../test/helpers.ts";

const root = mkdtempSync(join(tmpdir(), "local-node-sh-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const bin = join(root, "bin");
mkdirSync(bin);
// the engine runs and lists no container and no network
writeFileSync(join(bin, "docker"), "#!/usr/bin/env bash\nexit 0\n");
// the relay: answers the chain id the fake tool left in $FAKE_STATE/relay, else nothing (connection refused)
writeFileSync(join(bin, "curl"), '#!/usr/bin/env bash\nif [ -f "$FAKE_STATE/relay" ]; then printf \'{"jsonrpc":"2.0","id":1,"result":"%s"}\' "$(cat "$FAKE_STATE/relay")"; exit 0; fi\nexit 7\n');
chmodSync(join(bin, "docker"), 0o755);
chmodSync(join(bin, "curl"), 0o755);

/** A fresh REHEARSAL_HOME holding a fake hedera-local 2.40.2 (so nothing is installed). */
function fakeHome(): { home: string; state: string } {
  const home = mkdtempSync(join(root, "home-"));
  const state = mkdtempSync(join(root, "state-"));
  const pkg = join(home, "tool/node_modules/@hashgraph/hedera-local");
  for (const d of ["build", "compose-network/grafana/datasources", "compose-network/prometheus"]) mkdirSync(join(pkg, d), { recursive: true });
  writeFileSync(join(pkg, "package.json"), '{\n  "name": "@hashgraph/hedera-local",\n  "version": "2.40.2"\n}\n');
  writeFileSync(join(pkg, "docker-compose.yml"), 'services:\n  db:\n    ports:\n      - "5433:5432"\n');
  writeFileSync(join(pkg, "build/constants.js"), "export const NECESSARY_PORTS = [5551, 5433];\n");
  writeFileSync(join(pkg, "compose-network/grafana/datasources/grafana_ds.yml"), "url: http://172.27.0.2\n");
  writeFileSync(join(pkg, "compose-network/prometheus/prometheus.yml"), "target: 172.27.0.3\n");
  // FAKE_PLAN: one word per start, "up" (exit 0, relay 298), "terminated" (prints it, exit 0, no relay),
  // "fail" (exit 1), "296" (exit 0, a relay that answers another chain)
  writeFileSync(
    join(pkg, "build/index.js"),
    `const fs = require("node:fs"); const path = require("node:path");
const state = process.env.FAKE_STATE; const cmd = process.argv[2];
fs.appendFileSync(path.join(state, "calls"), cmd + "\\n");
if (cmd === "stop") { fs.rmSync(path.join(state, "relay"), { force: true }); process.exit(0); }
const n = fs.readFileSync(path.join(state, "calls"), "utf8").split("\\n").filter((l) => l === "start").length;
const plan = (process.env.FAKE_PLAN || "").split(",")[n - 1] || "fail";
if (plan === "up") { fs.writeFileSync(path.join(state, "relay"), "0x12a"); console.log("Local node has been successfully started"); process.exit(0); }
if (plan === "296") { fs.writeFileSync(path.join(state, "relay"), "0x128"); process.exit(0); }
if (plan === "terminated") { console.log("TERMINATED due to docker's misconfiguration"); process.exit(0); }
process.exit(1);
`,
  );
  return { home, state };
}

function start(plan: string): { code: number | null; text: string; calls: string[] } {
  const { home, state } = fakeHome();
  const run = spawnSync("bash", [join(REPO_ROOT, "ops/rehearsal/local-node.sh"), "start"], {
    encoding: "utf8",
    env: { PATH: `${bin}:${process.env["PATH"] ?? ""}`, HOME: root, REHEARSAL_HOME: home, REHEARSAL_RELAY_WAIT_SECONDS: "0", FAKE_STATE: state, FAKE_PLAN: plan },
    timeout: 60_000,
  });
  const callsFile = join(state, "calls");
  const calls = existsSync(callsFile) ? readFileSync(callsFile, "utf8").split("\n").filter(Boolean) : [];
  return { code: run.status, text: `${run.stdout}${run.stderr}`, calls };
}

describe("local-node.sh start: good only when the relay answers chain 298", () => {
  it("a start whose relay answers 298 is good at once (no stop, no second start)", () => {
    const r = start("up");
    expect(r.code, r.text).toBe(0);
    expect(r.calls).toEqual(["start"]);
    expect(r.text).toContain("the relay answers chain 298");
  });

  it("a start that prints TERMINATED and exits 0 but leaves no relay is retried once (stop, start)", () => {
    const r = start("terminated,up");
    expect(r.code, r.text).toBe(0);
    expect(r.calls).toEqual(["start", "stop", "start"]);
    expect(r.text).toContain("did not answer chain 298");
  });

  it("a start that fails outright is retried once too", () => {
    const r = start("fail,up");
    expect(r.code, r.text).toBe(0);
    expect(r.calls).toEqual(["start", "stop", "start"]);
  });

  it("fails (exit 1) when the second start leaves no relay either, or a relay of another chain; never a third start, and the network is stopped", () => {
    for (const plan of ["terminated,terminated", "296,296", "fail,fail"]) {
      const r = start(plan);
      expect(r.code, `${plan}: ${r.text}`).toBe(1);
      expect(r.calls, plan).toEqual(["start", "stop", "start", "stop"]);
      expect(r.text).toContain("the second start failed too");
    }
  });

  it("after a failed second start nothing of the network is left up (the fake relay is gone)", () => {
    const { home, state } = fakeHome();
    const run = spawnSync("bash", [join(REPO_ROOT, "ops/rehearsal/local-node.sh"), "start"], {
      encoding: "utf8",
      env: { PATH: `${bin}:${process.env["PATH"] ?? ""}`, HOME: root, REHEARSAL_HOME: home, REHEARSAL_RELAY_WAIT_SECONDS: "0", FAKE_STATE: state, FAKE_PLAN: "fail,296" },
      timeout: 60_000,
    });
    expect(run.status).toBe(1);
    expect(readFileSync(join(state, "calls"), "utf8").split("\n").filter(Boolean)).toEqual(["start", "stop", "start", "stop"]);
    expect(existsSync(join(state, "relay"))).toBe(false);
  });

  it("refuses a wait that is not a number of seconds, before anything runs", () => {
    const { home, state } = fakeHome();
    const run = spawnSync("bash", [join(REPO_ROOT, "ops/rehearsal/local-node.sh"), "start"], {
      encoding: "utf8",
      env: { PATH: `${bin}:${process.env["PATH"] ?? ""}`, HOME: root, REHEARSAL_HOME: home, REHEARSAL_RELAY_WAIT_SECONDS: "2m", FAKE_STATE: state, FAKE_PLAN: "up" },
    });
    expect(run.status).toBe(2);
    expect(existsSync(join(state, "calls"))).toBe(false);
  });
});
