import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gatewayCompose } from "../src/compose.ts";
import { DSTACK_IMAGE, phalaDeployArgs, PhalaDeployError } from "../src/phala.ts";

const base = { name: "sealcell-gateway", composePath: "out/docker-compose.yml", instanceType: "tdx.small" };

describe("the Phala deploy wrapper", () => {
  it("always pins dstack 0.6.6 and keeps logs and system information private", () => {
    const args = phalaDeployArgs({ ...base, envFile: "secrets/gateway.env", node: "prod9" });
    expect(args).toEqual([
      "deploy", "--name", "sealcell-gateway", "--compose", "out/docker-compose.yml",
      "--image", "dstack-0.6.6", "--instance-type", "tdx.small",
      "--no-public-logs", "--no-public-sysinfo", "--no-pre-launch-script",
      "--env", "secrets/gateway.env", "--node", "prod9", "--wait",
    ]);
    expect(phalaDeployArgs({ ...base, image: DSTACK_IMAGE })).toContain(DSTACK_IMAGE);
    expect(phalaDeployArgs(base)).not.toContain("--dev-os");
    expect(phalaDeployArgs(base)).not.toContain("--public-logs");
    // Phala Cloud's default pre-launch script (root, before the containers) is never accepted (I14)
    expect(phalaDeployArgs(base)).toContain("--no-pre-launch-script");
    expect(phalaDeployArgs(base)).not.toContain("--pre-launch-script");
  });

  it("refuses another system image, --dev-os, and secrets on the command line", () => {
    expect(() => phalaDeployArgs({ ...base, image: "dstack-0.6.7" })).toThrow(PhalaDeployError);
    expect(() => phalaDeployArgs({ ...base, image: "dstack-dev-0.5.12" })).toThrow(/dstack-0.6.6/);
    expect(() => phalaDeployArgs({ ...base, devOs: true })).toThrow(/dev-os/);
    expect(() => phalaDeployArgs({ ...base, envFile: "REDPILL_API_KEY=abc" })).toThrow(/env file/);
    expect(() => phalaDeployArgs({ ...base, instanceType: "tdx.huge" })).toThrow(/instance type/);
  });

  it("prints the command in a dry run, and refuses a compose that fails I14", () => {
    const dir = mkdtempSync(join(tmpdir(), "phala-wrapper-"));
    const good = gatewayCompose({ name: "sealcell-gateway", image: `ghcr.io/example/gw@sha256:${"a".repeat(64)}`, imageVersion: "0.1.0", enclaveRegistry: `0x${"1".repeat(40)}`, redpillAcceptedComposeHashes: [] });
    writeFileSync(join(dir, "good.yml"), good.dockerCompose);
    writeFileSync(join(dir, "dev.yml"), `${good.dockerCompose}  dev-box:\n    image: ghcr.io/example/dev@sha256:${"b".repeat(64)}\n    privileged: true\n`);
    const cli = join(import.meta.dirname, "..", "src", "cli", "deploy-phala.ts");
    // an empty PHALA_BIN (a loaded .env with the line left empty) runs the default `phala`, never ""
    const dry = spawnSync(process.execPath, [cli, "--name", "sealcell-gateway", "--compose", join(dir, "good.yml"), "--dry-run"], { encoding: "utf8", env: { ...process.env, PHALA_BIN: "" } });
    expect(dry.status).toBe(0);
    expect(JSON.parse(dry.stdout).command).toBe(`phala deploy --name sealcell-gateway --compose ${join(dir, "good.yml")} --image dstack-0.6.6 --instance-type tdx.small --no-public-logs --no-public-sysinfo --no-pre-launch-script --wait`);
    const refused = spawnSync(process.execPath, [cli, "--name", "sealcell-gateway", "--compose", join(dir, "dev.yml"), "--dry-run"], { encoding: "utf8" });
    expect(refused.status).toBe(1);
    expect(refused.stdout).toContain("dev-box");
  }, 60_000);
});
