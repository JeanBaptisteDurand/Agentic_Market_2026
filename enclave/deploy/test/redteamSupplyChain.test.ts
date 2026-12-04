// Red team goal 8, finding S8-3: the runbook loads the whole .env into the shell (`set -a; . ./.env`),
// then runs deploy-phala.ts, which started the Phala CLI (an npm package installed outside our lockfile,
// with its own floating dependencies) with that whole environment: every key of the team reached it.
// Now the CLI gets only what a tool needs to run and its own PHALA_* settings.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gatewayCompose } from "../src/compose.ts";
import { phalaChildEnv } from "../src/phala.ts";

// Placeholder values only: the names are those of .env.example; no value is a key.
const LOADED_ENV = {
  DEPLOYER_PRIVATE_KEY: "placeholder-deployer",
  OPERATOR_KEY: "placeholder-operator",
  VERIFIER_PRIVATE_KEY: "placeholder-verifier",
  SKILL_CREATOR_PRIVATE_KEY: "placeholder-creator",
  MACHINES_TOPIC_KEY: "placeholder-topic",
  REDPILL_API_KEY: "placeholder-redpill",
};

describe("S8-3: the Phala CLI never sees the rest of a loaded .env", () => {
  it("runs the CLI with its own settings and what a tool needs, without the team's keys", () => {
    const dir = mkdtempSync(join(tmpdir(), "phala-env-"));
    const good = gatewayCompose({ name: "sealcell-gateway", image: `ghcr.io/example/gw@sha256:${"a".repeat(64)}`, imageVersion: "0.1.0", enclaveRegistry: `0x${"1".repeat(40)}`, redpillAcceptedComposeHashes: [] });
    writeFileSync(join(dir, "good.yml"), good.dockerCompose);
    writeFileSync(join(dir, "gateway.env"), "# the machine's secrets (none here)\n");
    const seen = join(dir, "seen.env");
    const stub = join(dir, "phala");
    writeFileSync(stub, `#!/bin/sh\nenv > '${seen}'\nexit 0\n`);
    chmodSync(stub, 0o755);
    const cli = join(import.meta.dirname, "..", "src", "cli", "deploy-phala.ts");
    const r = spawnSync(process.execPath, [cli, "--name", "sealcell-gateway", "--compose", join(dir, "good.yml"), "--env-file", join(dir, "gateway.env")], {
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", HOME: dir, PHALA_BIN: stub, PHALA_CLOUD_API_KEY: "placeholder-phala", ...LOADED_ENV },
    });
    expect(r.status).toBe(0);
    const env = readFileSync(seen, "utf8");
    expect(env).toContain("PHALA_CLOUD_API_KEY=placeholder-phala");
    expect(env).toContain("PATH=/usr/bin:/bin");
    for (const name of Object.keys(LOADED_ENV)) expect(env).not.toContain(`${name}=`);
  }, 60_000);

  it("keeps an allowlist, not a denylist: an unknown variable is dropped", () => {
    expect(phalaChildEnv({ PATH: "/bin", PHALA_CLOUD_API_PREFIX: "https://x", SOMETHING_NEW_KEY: "v", HEDERA_OPERATOR: "v", PHALA: "v", "PHALA_x": "v" })).toEqual({ PATH: "/bin", PHALA_CLOUD_API_PREFIX: "https://x" });
  });
});
