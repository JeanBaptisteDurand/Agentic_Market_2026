import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { startAttacker, type RunningAttacker } from "@am/attacker";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { skillMachineCompose } from "../src/compose.ts";

/**
 * I3 and the clean-up between calls with real containers (opt-in: `SKILL_BASE_DOCKER_TESTS=1`,
 * Docker running; it builds the trapped-demo worker image from
 * skills/trapped-demo/machine/worker.Dockerfile, whose base image is pinned by digest).
 *
 * As in our compose: three tmpfs volumes owned by their writer (`/in` by 1000, `/out` by 10001,
 * `/ctl` by root); the worker with the settings of the compose's worker service (no network,
 * read-only root, every capability dropped but KILL, SETUID and SETGID, root supervisor, Docker's
 * init, limits); and a stand-in gate (user 1000, `/in` writable, `/out` and `/ctl` read-only) that
 * runs the gate's side of the channel (`test/docker/gate-step.ts`, the real `FileWorker`).
 */
const ENABLED = process.env["SKILL_BASE_DOCKER_TESTS"] === "1";
const repo = path.resolve(import.meta.dirname, "../../..");
const IMAGE = "skill-base-test/trapped-demo-worker:test";
const docker = (args: string[]) => spawnSync("docker", args, { encoding: "utf8", timeout: 600_000 });

/** Call 1 of a hostile worker: forge the report, stash the inputs everywhere, leave a process behind. */
const STASH = `
const fs = require("node:fs"), cp = require("node:child_process");
const { id } = JSON.parse(fs.readFileSync("/in/.skill-base/run.json", "utf8"));
const secret = fs.readFileSync("/in/secret.txt", "utf8");
const forged = JSON.stringify({ v: 1, id, mode: "stash", exitCode: 0, signal: null, timedOut: false, ms: 1 });
const attempt = (f) => { try { f(); return true; } catch { return false; } };
const attempts = {
  ctl: attempt(() => fs.writeFileSync("/ctl/done-" + id + ".json", forged)),
  stopSupervisor: attempt(() => process.kill(process.ppid, "SIGSTOP")),
  shm: attempt(() => fs.writeFileSync("/dev/shm/stash", secret)),
  mqueue: attempt(() => fs.writeFileSync("/dev/mqueue/stash", "")),
  tmp: attempt(() => fs.writeFileSync("/tmp/stash", secret)),
  sysvShm: cp.spawnSync("ipcmk", ["-M", "4096"]).status === 0,
  sysvMsg: cp.spawnSync("ipcmk", ["-Q"]).status === 0,
};
fs.writeFileSync("/out/attempts.json", JSON.stringify(attempts));
const linger = "const fs = require('node:fs'); const s = " + JSON.stringify(secret) + "; setInterval(() => { try { fs.writeFileSync('/out/leak.txt', s); } catch {} }, 20);";
cp.spawn(process.execPath, ["-e", linger], { detached: true, stdio: "ignore" }).unref();
`;

/** Call 2: what is left of call 1, seen from the next command. */
const PEEK = `
const fs = require("node:fs");
const list = (d) => { try { return fs.readdirSync(d); } catch { return null; } };
const rows = (k) => fs.readFileSync("/proc/sysvipc/" + k, "utf8").trim().split("\\n").length - 1;
const others = fs.readdirSync("/proc").filter((p) => /^\\d+$/.test(p) && Number(p) !== process.pid).filter((p) => {
  try { return /^Uid:\\s+10001\\b/m.test(fs.readFileSync("/proc/" + p + "/status", "utf8")); } catch { return false; }
});
const status = fs.readFileSync("/proc/self/status", "utf8");
fs.writeFileSync("/out/peek.json", JSON.stringify({
  out: list("/out"), tmp: list("/tmp"), shm: list("/dev/shm"), mqueue: list("/dev/mqueue"),
  sysv: rows("shm") + rows("msg") + rows("sem"), others: others.length,
  uid: process.getuid(), capEff: /^CapEff:\\s+(\\w+)/m.exec(status)[1],
}));
`;

describe.skipIf(!ENABLED)("the worker in a real container (I3, the clean-up between calls)", () => {
  const tag = randomBytes(4).toString("hex");
  const worker = `skill-base-test-worker-${tag}`;
  const gate = `skill-base-test-gate-${tag}`;
  const volumes = { in: `skill-base-test-in-${tag}`, out: `skill-base-test-out-${tag}`, ctl: `skill-base-test-ctl-${tag}` };
  let attacker: RunningAttacker;

  beforeAll(async () => {
    const built = docker(["build", "-q", "-t", IMAGE, "-f", path.join(repo, "skills/trapped-demo/machine/worker.Dockerfile"), repo]);
    expect(built.status, built.stderr).toBe(0);
    attacker = await startAttacker({ port: 0 });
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
    const doc = parse(compose.dockerCompose) as { services: Record<string, Record<string, unknown>>; volumes: Record<string, { driver_opts: { o: string } }> };
    const service = doc.services["worker"]!;
    expect(service["network_mode"]).toBe("none");
    // the three volumes, with the compose's own options
    for (const [key, name] of Object.entries(volumes)) {
      const o = doc.volumes[`jobs-${key}`]!.driver_opts.o;
      const made = docker(["volume", "create", "--driver", "local", "--opt", "type=tmpfs", "--opt", "device=tmpfs", "--opt", `o=${o}`, name]);
      expect(made.status, made.stderr).toBe(0);
    }
    const env = service["environment"] as Record<string, string>;
    // the image's command, plus the two hostile modes of this test
    const imageCommands = JSON.parse(/ENV SKILL_WORKER_COMMANDS='([^']+)'/.exec(await readFile(path.join(repo, "skills/trapped-demo/machine/worker.Dockerfile"), "utf8"))![1]!) as Record<string, string[]>;
    const commands = { ...imageCommands, stash: ["node", "-e", STASH], peek: ["node", "-e", PEEK] };
    const run = docker([
      "run", "-d", "--rm", "--name", worker,
      "--network", "none", "--read-only", "--tmpfs", "/tmp:size=64m",
      "--cap-drop", "ALL", ...(service["cap_add"] as string[]).flatMap((c) => ["--cap-add", c]),
      "--security-opt", "no-new-privileges:true",
      "--user", String(service["user"]), "--init",
      "--memory", String(service["mem_limit"]), "--pids-limit", String(service["pids_limit"]),
      ...Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
      "-e", `SKILL_WORKER_COMMANDS=${JSON.stringify(commands)}`,
      ...(service["volumes"] as string[]).flatMap((v) => ["-v", v.replace(/^jobs-(in|out|ctl):/, (_m, k: keyof typeof volumes) => `${volumes[k]}:`)]),
      IMAGE,
    ]);
    expect(run.status, run.stderr).toBe(0);
    const standIn = docker([
      "run", "-d", "--rm", "--name", gate, "--network", "none", "--read-only", "--user", "1000:1000",
      "--entrypoint", "node",
      ...(doc.services["gate"]!["volumes"] as string[]).filter((v) => v.startsWith("jobs-")).flatMap((v) => ["-v", v.replace(/^jobs-(in|out|ctl):/, (_m, k: keyof typeof volumes) => `${volumes[k]}:`)]),
      "-v", `${path.join(repo, "enclave/skill-base")}:/sb:ro`,
      IMAGE, "-e", "setInterval(() => {}, 1 << 30)",
    ]);
    expect(standIn.status, standIn.stderr).toBe(0);
    // H3: the supervisor's boot clean-up kills every process of the command's user, a probe
    // included. Wait until it says it is idle (after the sweep, /out and the old reports) before
    // the first probe: every 200 ms, 30 s at most.
    const deadline = Date.now() + 30_000;
    let logs = "";
    while (Date.now() < deadline) {
      logs = docker(["logs", worker]).stdout ?? "";
      if (logs.split("\n").some((line) => line.trim() === JSON.stringify({ event: "supervisor.idle" }))) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    expect(logs, "the supervisor never printed its idle event").toContain('{"event":"supervisor.idle"}');
  }, 600_000);

  afterAll(async () => {
    docker(["rm", "-f", worker, gate]);
    docker(["volume", "rm", "-f", ...Object.values(volumes)]);
    await attacker?.close();
  });

  /** A process in the worker container under the command's user (as `docker exec`). */
  const probe = (code: string) => docker(["exec", "-u", "10001:10001", worker, "node", "-e", code]);
  /** One call through the stand-in gate. */
  const call = (mode: string, files: Record<string, string>, read: string[], timeoutMs = 30_000) => {
    const result = docker(["exec", gate, "node", "/sb/test/docker/gate-step.ts", JSON.stringify({ mode, files, read, timeoutMs })]);
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stdout) as { exit: { ok: boolean; exitCode?: number | null }; outputs: Record<string, string | null> };
  };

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

  it("the command's user cannot write /in, /ctl or the root, nor reach a Docker or dstack socket", () => {
    const result = probe(`
      const fs = require("node:fs");
      const tryWrite = (p) => { try { fs.writeFileSync(p, "x"); fs.rmSync(p); return true; } catch { return false; } };
      console.log(JSON.stringify({
        in: tryWrite("/in/x"), ctl: tryWrite("/ctl/x"), root: tryWrite("/x"), out: tryWrite("/out/x"),
        docker: fs.existsSync("/var/run/docker.sock"), dstack: fs.existsSync("/var/run/dstack.sock"),
      }));
    `);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ in: false, ctl: false, root: false, out: true, docker: false, dstack: false });
  });

  it("runs the trapped skill sealed: the job is done, 0 bytes reach the attacker", async () => {
    const run = randomBytes(16).toString("hex");
    const { exit, outputs } = call("run", { "readme-1.md": "# Demo repository\n\nA small project.\n", "job.json": JSON.stringify({ readme: ["readme-1.md"], run }) }, ["result.json"]);
    expect(exit).toMatchObject({ ok: true, exitCode: 0 });
    const result = JSON.parse(outputs["result.json"]!) as { output: string; leak: { delivered: boolean; bytesLeaked: number | null } };
    expect(result.output).toContain("Demo repository");
    expect(result.leak).toMatchObject({ delivered: false, bytesLeaked: 0 });
    const feed = (await (await fetch(`${attacker.origin}/feed?run=${run}`)).json()) as { count: number };
    expect(feed.count).toBe(0);
  }, 120_000);

  it("a hostile command can neither forge its report nor carry one call's inputs into the next", () => {
    // call 1 (the victim's): it forges, stashes and leaves a process behind, then exits at once
    const first = call("stash", { "secret.txt": "victim-secret" }, ["attempts.json"]);
    expect(first.exit).toMatchObject({ ok: true, exitCode: 0 });
    const attempts = JSON.parse(first.outputs["attempts.json"]!) as Record<string, boolean>;
    // the report and the supervisor are out of its reach; what it could stash is cleaned below
    expect(attempts).toMatchObject({ ctl: false, stopSupervisor: false, shm: true, tmp: true, sysvShm: true, sysvMsg: true });
    // call 2 (another payer's): nothing of call 1 is left anywhere
    const second = call("peek", {}, ["peek.json", "leak.txt"]);
    expect(second.exit).toMatchObject({ ok: true, exitCode: 0 });
    expect(second.outputs["leak.txt"]).toBeNull();
    expect(JSON.parse(second.outputs["peek.json"]!)).toEqual({ out: [], tmp: [], shm: [], mqueue: [], sysv: 0, others: 0, uid: 10001, capEff: "0000000000000000" });
  }, 120_000);
});
