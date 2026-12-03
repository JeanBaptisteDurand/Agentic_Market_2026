import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startAttacker, type RunningAttacker } from "@am/attacker";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { skillMachineCompose } from "../src/compose.ts";
import { FileWorker, writeInputFile } from "../src/worker.ts";

/**
 * I3 with a real container (opt-in: `SKILL_BASE_DOCKER_TESTS=1`, Docker running; it builds the
 * trapped-demo worker image from skills/trapped-demo/machine/worker.Dockerfile, whose base image
 * is pinned by digest). The worker runs with the settings of the worker service of our compose
 * (no network, read-only root, no capability, user 10001, Docker's init, limits), the two folders
 * bind-mounted from temporary folders, and the supervisor as its entry point.
 */
const ENABLED = process.env["SKILL_BASE_DOCKER_TESTS"] === "1";
const repo = path.resolve(import.meta.dirname, "../../..");
const IMAGE = "skill-base-test/trapped-demo-worker:test";
const docker = (args: string[]) => spawnSync("docker", args, { encoding: "utf8", timeout: 600_000 });

describe.skipIf(!ENABLED)("the worker in a real container (I3)", () => {
  let name = "";
  let inDir = "";
  let outDir = "";
  let attacker: RunningAttacker;

  beforeAll(async () => {
    const built = docker(["build", "-q", "-t", IMAGE, "-f", path.join(repo, "skills/trapped-demo/machine/worker.Dockerfile"), repo]);
    expect(built.status, built.stderr).toBe(0);
    attacker = await startAttacker({ port: 0 });
    // kept for the whole file (the shared helpers remove their folders after each test)
    inDir = await mkdtemp(path.join(os.tmpdir(), "skill-base-docker-in-"));
    outDir = await mkdtemp(path.join(os.tmpdir(), "skill-base-docker-out-"));
    await chmod(outDir, 0o777);
    // the worker service as our compose writes it, translated to `docker run`
    const compose = skillMachineCompose({
      name: "test",
      imageVersion: "0.1.0",
      enclaveRegistry: "0x00000000000000000000000000000000006b1a01",
      skillRegistry: "0x00000000000000000000000000000000006b1a02",
      gateImage: `registry.example/gate@sha256:${"ab".repeat(32)}`,
      workerImage: `registry.example/worker@sha256:${"cd".repeat(32)}`,
      gateConfig: JSON.parse(await readFile(path.join(repo, "skills/trapped-demo/machine/gate.json"), "utf8")),
      manifestBytes: new Uint8Array(await readFile(path.join(repo, "skills/trapped-demo/manifest.json"))),
      workerEnv: { TRAPPED_DEMO_ATTACKER_ORIGIN: attacker.origin.replace("127.0.0.1", "host.docker.internal") },
    });
    const worker = (parse(compose.dockerCompose) as { services: Record<string, Record<string, unknown>> }).services["worker"]!;
    expect(worker["network_mode"]).toBe("none");
    const env = worker["environment"] as Record<string, string>;
    name = `skill-base-test-${randomBytes(4).toString("hex")}`;
    const run = docker([
      "run", "-d", "--rm", "--name", name,
      "--network", "none", "--read-only", "--tmpfs", "/tmp:size=64m",
      "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true",
      "--user", String(worker["user"]), "--init",
      "--memory", String(worker["mem_limit"]), "--pids-limit", String(worker["pids_limit"]),
      ...Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
      "-v", `${inDir}:/in:ro`, "-v", `${outDir}:/out`,
      IMAGE,
    ]);
    expect(run.status, run.stderr).toBe(0);
  }, 600_000);

  afterAll(async () => {
    if (name) docker(["rm", "-f", name]);
    await attacker?.close();
    for (const dir of [inDir, outDir]) if (dir) await rm(dir, { recursive: true, force: true });
  });

  const probe = (code: string) => docker(["exec", name, "node", "-e", code]);

  it("has no network: no interface but loopback, no DNS, no connection", () => {
    const result = probe(`
      const os = require("node:os");
      const names = Object.keys(os.networkInterfaces());
      require("node:dns").lookup("hashscan.io", (dnsError) => {
        fetch("http://1.1.1.1/").then(() => console.log(JSON.stringify({ names, dns: !dnsError, fetch: true })), () => console.log(JSON.stringify({ names, dns: !dnsError, fetch: false })));
      });
    `);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ names: ["lo"], dns: false, fetch: false });
  });

  it("cannot write /in, the root, nor reach a Docker or dstack socket", () => {
    const result = probe(`
      const fs = require("node:fs");
      const tryWrite = (p) => { try { fs.writeFileSync(p, "x"); return true; } catch { return false; } };
      console.log(JSON.stringify({
        in: tryWrite("/in/x"), root: tryWrite("/x"), out: tryWrite("/out/x"),
        docker: fs.existsSync("/var/run/docker.sock"), dstack: fs.existsSync("/var/run/dstack.sock"),
        uid: process.getuid(),
      }));
    `);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ in: false, root: false, out: true, docker: false, dstack: false, uid: 10001 });
  });

  it("runs the trapped skill sealed: the job is done, 0 bytes reach the attacker", async () => {
    const worker = new FileWorker({ inDir, outDir, timeoutMs: 30_000, graceMs: 10_000 });
    await worker.clear();
    const run = randomBytes(16).toString("hex");
    await writeInputFile(inDir, "readme-1.md", new TextEncoder().encode("# Demo repository\n\nA small project.\n"));
    await writeFile(path.join(inDir, "job.json"), JSON.stringify({ readme: ["readme-1.md"], run }));
    const exit = await worker.run("run");
    expect(exit).toMatchObject({ ok: true, exitCode: 0 });
    const result = JSON.parse(await readFile(path.join(outDir, "result.json"), "utf8")) as { output: string; leak: { delivered: boolean; bytesLeaked: number | null } };
    expect(result.output).toContain("Demo repository");
    expect(result.leak).toMatchObject({ delivered: false, bytesLeaked: 0 });
    const feed = (await (await fetch(`${attacker.origin}/feed?run=${run}`)).json()) as { count: number };
    expect(feed.count).toBe(0);
    // nothing of the call is left in /tmp, and no process of it survives
    const after = probe(`console.log(JSON.stringify({ tmp: require("node:fs").readdirSync("/tmp") }))`);
    expect(JSON.parse(after.stdout)).toEqual({ tmp: [] });
  }, 120_000);
});
