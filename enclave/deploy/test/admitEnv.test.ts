import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { machinesTopicKeyFrom, notDeployedMessage, readAdmissionTargets } from "../src/cli/admitEnv.ts";

const example = join(import.meta.dirname, "../../../deployments/hedera-testnet.example.json");
const cli = join(import.meta.dirname, "../src/cli/admit.ts");
const FAKE_VERIFIER = `0x${"11".repeat(32)}`;
const FAKE_TOPIC_KEY = `0x${"22".repeat(32)}`;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "admit-env-"));
  dirs.push(d);
  return d;
}

describe("the machines topic key", () => {
  it("route C uses VERIFIER_KEY when MACHINES_TOPIC_KEY is not set", () => {
    expect(machinesTopicKeyFrom({ VERIFIER_KEY: FAKE_VERIFIER }, "C")).toBe(FAKE_VERIFIER);
    expect(machinesTopicKeyFrom({ VERIFIER_KEY: FAKE_VERIFIER, MACHINES_TOPIC_KEY: "" }, "C")).toBe(FAKE_VERIFIER);
  });
  it("MACHINES_TOPIC_KEY wins in both routes", () => {
    expect(machinesTopicKeyFrom({ VERIFIER_KEY: FAKE_VERIFIER, MACHINES_TOPIC_KEY: FAKE_TOPIC_KEY }, "C")).toBe(FAKE_TOPIC_KEY);
    expect(machinesTopicKeyFrom({ MACHINES_TOPIC_KEY: FAKE_TOPIC_KEY }, "A")).toBe(FAKE_TOPIC_KEY);
  });
  it("route A never borrows the verifier key; nothing set gives nothing (the operator's key)", () => {
    expect(machinesTopicKeyFrom({ VERIFIER_KEY: FAKE_VERIFIER }, "A")).toBeUndefined();
    expect(machinesTopicKeyFrom({}, "C")).toBeUndefined();
  });
});

describe("the admission targets", () => {
  it("reads EnclaveRegistry and the machines topic from the deployments file", () => {
    const dir = tempDir();
    const file = join(dir, "hedera-testnet.json");
    const doc = JSON.parse(readFileSync(example, "utf8")) as { topics: Record<string, string> };
    doc.topics["machines"] = "0.0.7001";
    writeFileSync(file, JSON.stringify(doc));
    expect(readAdmissionTargets({ env: {}, deploymentsPath: file })).toEqual({ enclaveRegistry: "0x00000000000000000000000000000000000000e1", machinesTopic: "0.0.7001" });
  });
  it("the environment and the flag win over the file", () => {
    const r = readAdmissionTargets({ env: { ENCLAVE_REGISTRY: "0x00000000000000000000000000000000000000aa" }, deploymentsPath: example, machinesTopicFlag: "0.0.9" });
    expect(r).toEqual({ enclaveRegistry: "0x00000000000000000000000000000000000000aa", machinesTopic: "0.0.9" });
  });
  it("no file, or a file that is not JSON: nothing, and no throw", () => {
    const dir = tempDir();
    expect(readAdmissionTargets({ env: {}, deploymentsPath: join(dir, "absent.json") })).toEqual({});
    writeFileSync(join(dir, "bad.json"), "{ not json");
    expect(readAdmissionTargets({ env: {}, deploymentsPath: join(dir, "bad.json") })).toEqual({});
  });
  it("the refusal starts with not deployed yet", () => {
    expect(notDeployedMessage("deployments/hedera-testnet.json")).toMatch(/^not deployed yet: /);
  });
});

describe("admit.ts without a deployments file", () => {
  // a real node process loading the admission script's dependencies: slow under a parallel test run
  it("stops with not deployed yet before calling the machine", { timeout: 90_000 }, () => {
    const dir = tempDir();
    const env: Record<string, string> = { PATH: process.env["PATH"] ?? "" };
    // a machine URL nothing listens on: the message must come before any call to it
    const run = spawnSync(process.execPath, [cli, "--machine", "http://127.0.0.1:9", "--role", "inference", "--route", "C", "--deployments", join(dir, "absent.json"), "--dry-run"], { encoding: "utf8", env, timeout: 80_000 });
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/^not deployed yet: /);
  });
});
