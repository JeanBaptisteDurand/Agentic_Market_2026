/**
 * The fleet host's compose (I14, with the deploy lane's builder and checks) and image recipe.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { fleetHostCompose } from "@am/enclave-deploy";
import { readMachineEnv } from "@am/enclave-kit";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { readFleetHostEnv } from "../src/env.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const DIGEST = `registry.example/sealcell-fleet-host@sha256:${"ab".repeat(32)}`;
const REGISTRY = "0x00000000000000000000000000000000006B1A01";
const OWNERS = ["0.0.7019310", "0.0.7019311"];

async function filledExample() {
  const text = await readFile(here("../deploy/fleet-host.example.json"), "utf8");
  // The example cannot be used as it is: its image and registry are TODOs.
  expect(text).toMatch(/"image": "TODO/);
  expect(text).toMatch(/"enclaveRegistry": "TODO/);
  // nor its owner allowlist: the team's demo accounts go there (runbook step 7)
  expect(text).toMatch(/"ownerAllowlist": \["TODO/);
  const config = JSON.parse(text) as { name: string; imageVersion: string; maxAgentsPerOwner: number; extraEnv: Record<string, string> };
  return { ...config, image: DIGEST, enclaveRegistry: REGISTRY, ownerAllowlist: OWNERS, extraEnv: { ...config.extraEnv, GATEWAY_URL: "https://gateway.example" } };
}

describe("the fleet host's compose", () => {
  it("passes the I14 checks, measures the host's settings (its owner allowlist and per-owner cap included), and passes only the optional secrets encrypted", async () => {
    const built = fleetHostCompose(await filledExample());
    expect(built.role).toBe("fleet-host");
    expect(built.check).toMatchObject({ ok: true, errors: [] });
    expect(built.composeHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(built.appCompose).toMatchObject({ public_logs: false, public_sysinfo: false, public_tcbinfo: true });
    expect(built.appCompose["allowed_envs"]).toEqual(["HEDERA_JSON_RPC_BACKUP_URL", "MACHINE_OPERATOR", "PUBLIC_URL"]);
    const doc = parse(built.dockerCompose) as { services: Record<string, { image: string; environment: Record<string, string>; volumes: string[]; read_only: boolean; cap_drop: string[] }> };
    const service = doc.services["fleet-host"]!;
    expect(service.image).toBe(DIGEST);
    expect(service.read_only).toBe(true);
    expect(service.cap_drop).toEqual(["ALL"]);
    expect(service.volumes).toEqual(["/var/run/dstack.sock:/var/run/dstack.sock"]);
    // The clear settings are what the machine reads: the kit's and the host's environments accept them.
    const clear = Object.fromEntries(Object.entries(service.environment).filter(([, v]) => !v.startsWith("${")));
    expect(clear).toMatchObject({ ENCLAVE_REGISTRY: REGISTRY.toLowerCase(), GATEWAY_URL: "https://gateway.example", IMAGE_VERSION: "0.1.0", PORT: "8080" });
    expect(readMachineEnv(clear)).toMatchObject({ ENCLAVE_REGISTRY: REGISTRY.toLowerCase(), PORT: 8080, TEE: "dstack" });
    expect(readFleetHostEnv(clear).GATEWAY_URL).toBe("https://gateway.example");
    // the launch limits are measured settings the host reads (never in allowed_envs)
    expect(clear).toMatchObject({ OWNER_ALLOWLIST: "0.0.7019310,0.0.7019311", MAX_AGENTS_PER_OWNER: "3" });
    expect(readFleetHostEnv(clear)).toMatchObject({ OWNER_ALLOWLIST: OWNERS, MAX_AGENTS_PER_OWNER: 3 });
    // Never the mock TEE in a real compose.
    expect(clear["TEE"]).toBeUndefined();
  });

  it("is built from an image pinned by its digest only", async () => {
    const config = await filledExample();
    expect(() => fleetHostCompose({ ...config, image: "registry.example/sealcell-fleet-host:latest" })).toThrow(/digest/);
  });
});

describe("the fleet host's image", () => {
  it("installs the fleet host's production dependencies with the workstation's gateway client, needs the deployments file, and runs main.ts as a non-root user", async () => {
    const dockerfile = await readFile(here("../deploy/fleet-host.Dockerfile"), "utf8");
    expect(dockerfile).toMatch(/pnpm install --frozen-lockfile --prod --filter "@am\/fleet-host\.\.\."/);
    expect(dockerfile).toMatch(/test -f deployments\/hedera-testnet\.json/);
    // the build log says why it stops (the literal runbook run saw only "exit code: 1")
    expect(dockerfile).toMatch(/deployments\/hedera-testnet\.json is missing: build the fleet host image after runbook steps 2 and 3/);
    const removed = /rm -rf ([^\n]*\\\n[^\n]*)/.exec(dockerfile)?.[1] ?? "";
    expect(removed).not.toMatch(/packages\/cli/);
    expect(removed).not.toMatch(/deployments/);
    expect(dockerfile).toMatch(/exec node \/app\/enclave\/fleet-host\/src\/main\.ts/);
    expect(dockerfile).toMatch(/^USER node$/m);
    const ignore = await readFile(here("../deploy/fleet-host.Dockerfile.dockerignore"), "utf8");
    for (const secret of ["**/.env", "**/*.key", "**/*.pem", ".secrets", "wallets"]) expect(ignore.split("\n")).toContain(secret);
  });
});

describe("the example's owner allowlist", () => {
  it("cannot be built while it is a TODO", async () => {
    const config = { ...(await filledExample()) } as Record<string, unknown>;
    const raw = JSON.parse(await readFile(here("../deploy/fleet-host.example.json"), "utf8")) as { ownerAllowlist: string[] };
    expect(() => fleetHostCompose({ ...(config as Parameters<typeof fleetHostCompose>[0]), ownerAllowlist: raw.ownerAllowlist })).toThrow(/TODO/);
  });
});
