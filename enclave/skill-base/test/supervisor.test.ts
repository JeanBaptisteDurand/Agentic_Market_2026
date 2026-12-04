import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { access, mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { canSweep, CLEAN_TIMEOUT_MS, cleanUp, optionsFromEnv, parseRunRequest, POLL_MS, sysvObjectsOf } from "../worker/supervisor.ts";
import { GateConfigSchema } from "../src/config.ts";
import { DEFAULT_GRACE_MS, OutputError, readOutputFile, SlotBusyError, WorkerSlot, writeInputFile } from "../src/worker.ts";
import { startWorker, TEST_GRACE_MS, tempDir, waitForFile, workerScript } from "./helpers.ts";

const node = process.execPath;

/** A worker that copies /in/a.txt to /out/b.txt, leaves a file in /tmp, and exits with the code in /in/code. */
const COPY = `
import { readFileSync, writeFileSync, existsSync } from "node:fs";
const [mode, inDir, outDir, tmpDir] = process.argv.slice(2);
const code = existsSync(inDir + "/code") ? Number(readFileSync(inDir + "/code", "utf8")) : 0;
if (existsSync(inDir + "/a.txt")) writeFileSync(outDir + "/b.txt", mode + ":" + readFileSync(inDir + "/a.txt", "utf8"));
if (tmpDir) writeFileSync(tmpDir + "/left-over", "x");
process.exit(code);
`;

describe("the worker supervisor and the file channel", () => {
  it("does a round trip and empties /out and /tmp between commands", async () => {
    const script = await workerScript(COPY);
    const w = await startWorkerFor(script, "run");
    await writeInputFile(w.inDir, "a.txt", new TextEncoder().encode("hello"));
    const exit = await w.worker.run("run");
    expect(exit).toMatchObject({ ok: true, exitCode: 0, timedOut: false });
    expect((await readOutputFile(w.outDir, "b.txt", 100)).toString()).toBe("run:hello");
    expect(await readdir(w.tmpDir)).toEqual([]);
    // a stray file in /out does not survive into the next command (the supervisor empties it first)
    await writeFile(path.join(w.outDir, "stale.txt"), "from the last call");
    await w.worker.clear();
    await writeInputFile(w.inDir, "a.txt", new TextEncoder().encode("again"));
    const second = await w.worker.run("run");
    expect(second).toMatchObject({ ok: true, exitCode: 0 });
    expect((await readdir(w.outDir)).sort()).toEqual(["b.txt"]);
    // the done reports are in the supervisor's folder only, the last one alone
    expect((await readdir(w.ctlDir)).filter((n) => n.startsWith("done-"))).toHaveLength(1);
  });

  it("never takes a done report the command wrote: the gate waits for the supervisor's", async () => {
    // the attack of the review: read the call id, forge the report in /out, keep running
    const script = await workerScript(`
      import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
      const [inDir, outDir] = process.argv.slice(2);
      const { id } = JSON.parse(readFileSync(inDir + "/.skill-base/run.json", "utf8"));
      const report = JSON.stringify({ v: 1, id, mode: "run", exitCode: 0, signal: null, timedOut: false, ms: 1 });
      mkdirSync(outDir + "/.skill-base", { recursive: true });
      writeFileSync(outDir + "/.skill-base/done-" + id + ".json", report);
      writeFileSync(outDir + "/done-" + id + ".json", report);
      setInterval(() => {}, 1000);
    `);
    const w = await startWorker(({ inDir, outDir }) => ({ run: [node, script, inDir, outDir] }), { timeoutMs: 1_500 });
    const started = Date.now();
    const exit = await w.worker.run("run");
    // answered only when the supervisor killed it at its time limit, not at the forged report
    expect(exit).toMatchObject({ ok: true, timedOut: true, signal: "SIGKILL" });
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_400);
  });

  it("stops (no report) when a clean-up fails, so the container restarts empty", async () => {
    const { supervise } = await import("../worker/supervisor.ts");
    const script = await workerScript(COPY);
    const inDir = await tempDir();
    const outDir = await tempDir();
    const ctlDir = await tempDir();
    // a scratch folder that cannot be emptied (it holds a folder the cleaner may not enter)
    const scratch = await tempDir();
    const locked = path.join(scratch, "locked");
    await mkdir(locked);
    await writeFile(path.join(locked, "f"), "x");
    const { chmod } = await import("node:fs/promises");
    await chmod(scratch, 0o555);
    try {
      const running = supervise({ inDir, outDir, ctlDir, tmpDir: null, scratchDirs: [scratch], runAs: null, sysvIpc: false, commands: { run: [node, script] }, timeoutMs: 5_000, pollMs: 10, env: {}, sweep: false });
      await expect(running).rejects.toThrow(/could not be emptied/);
      expect(await readdir(ctlDir)).toEqual([]);
    } finally {
      await chmod(scratch, 0o755);
    }
  });

  it("empties the scratch folders (shared memory) after each command", async () => {
    const shm = await tempDir("skill-base-shm-");
    const script = await workerScript(`
      import { writeFileSync } from "node:fs";
      writeFileSync(process.argv[2] + "/stash", "inputs of this call");
    `);
    const inDir = await tempDir();
    const outDir = await tempDir();
    const ctlDir = await tempDir();
    const { supervise } = await import("../worker/supervisor.ts");
    const { FileWorker } = await import("../src/worker.ts");
    const controller = new AbortController();
    let idle!: () => void;
    const ready = new Promise<void>((resolve) => (idle = resolve));
    const running = supervise({ inDir, outDir, ctlDir, tmpDir: null, scratchDirs: [shm], runAs: null, sysvIpc: false, commands: { run: [node, script, shm] }, timeoutMs: 5_000, pollMs: 10, env: {}, sweep: false, signal: controller.signal, onIdle: idle });
    // a request written before the supervisor is idle is one "found at boot", never run
    await ready;
    const worker = new FileWorker({ inDir, outDir, ctlDir, timeoutMs: 5_000, graceMs: TEST_GRACE_MS, pollMs: 10 });
    expect(await worker.run("run")).toMatchObject({ ok: true, exitCode: 0 });
    expect(await readdir(shm)).toEqual([]);
    controller.abort();
    await running;
  });

  it("finds the System V IPC objects of one user in /proc/sysvipc", () => {
    const tables: Record<string, string> = {
      shm: "       key      shmid perms                  size  cpid  lpid nattch   uid   gid  cuid  cgid      atime\n-1804502855          0   644                  4096    25     0      0 10001 10001 10001 10001          0\n         7          3   600                  4096    25     0      0     0     0     0     0          0\n",
      msg: "       key      msqid perms      cbytes       qnum lspid lrpid   uid   gid  cuid  cgid\n1768134081          5   644           0          0     0     0 10001 10001 10001 10001\n",
      sem: "       key      semid perms      nsems   uid   gid  cuid  cgid      otime      ctime\n",
    };
    expect(sysvObjectsOf(10001, (k) => tables[k] ?? null)).toEqual([{ flag: "-m", id: "0" }, { flag: "-q", id: "5" }]);
    expect(sysvObjectsOf(10001, () => null)).toEqual([]);
    expect(() => sysvObjectsOf(10001, () => "key id\n1 2\n")).toThrow(/uid column/);
  });

  it("the cleaner empties its folders and accepts a missing one", async () => {
    const a = await tempDir();
    await mkdir(path.join(a, "sub"));
    await writeFile(path.join(a, "sub", "x"), "x");
    await symlink("/etc/hosts", path.join(a, "link"));
    await cleanUp({ dirs: [a, path.join(a, "missing")], sysvIpc: false, sweep: false });
    expect(await readdir(a)).toEqual([]);
    expect(await readFile("/etc/hosts", "utf8")).not.toBe("");
  });

  it("reports the exit code of a refusal, and an unknown mode without running anything", async () => {
    const script = await workerScript(COPY);
    const w = await startWorkerFor(script, "run");
    await writeInputFile(w.inDir, "code", new TextEncoder().encode("2"));
    expect(await w.worker.run("run")).toMatchObject({ ok: true, exitCode: 2 });
    expect(await w.worker.run("nope")).toMatchObject({ ok: true, exitCode: null });
  });

  it("kills a worker at its time limit, with its children", { timeout: 90_000 }, async () => {
    const script = await workerScript(`
      import { spawn } from "node:child_process";
      import { writeFileSync } from "node:fs";
      const outDir = process.argv[4];
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      writeFileSync(outDir + "/child.pid", String(child.pid));
      setInterval(() => {}, 1000);
    `);
    // The worker must have started its child before the limit (two Node starts): 2 s is plenty on a
    // normal runner. A runner so slow that the worker was killed before it wrote child.pid has
    // tested the limit but not the children, so that case alone runs again with a limit no start
    // can miss (30 s; the test then waits for it), instead of reading a missing file.
    let pidFile: string | null = null;
    for (const limit of [2_000, 30_000]) {
      const w = await startWorkerFor(script, "run", limit);
      const exit = await w.worker.run("run");
      expect(exit).toMatchObject({ ok: true, timedOut: true, signal: "SIGKILL" });
      expect(exit.ok && exit.ms).toBeGreaterThanOrEqual(limit);
      const file = path.join(w.outDir, "child.pid");
      if (await access(file).then(() => true, () => false)) {
        pidFile = file;
        break;
      }
    }
    expect(pidFile, "the worker never started its child, even with a 30 s limit").not.toBeNull();
    // the child the worker started is killed with it (its process group), not left running
    const child = Number((await readFile(pidFile!, "utf8")).trim());
    expect(child).toBeGreaterThan(0);
    await expect(waitUntilGone(child)).resolves.toBe(true);
  });

  it("never runs a request it found at boot (a restarted supervisor does not run an old call again)", async () => {
    // each run of the command leaves a mark in a folder nobody empties
    const marks = await tempDir();
    const script = await workerScript(`
      import { appendFileSync } from "node:fs";
      appendFileSync(process.argv[2] + "/runs", "x");
    `);
    const inDir = await tempDir();
    await mkdir(path.join(inDir, ".skill-base"));
    await writeFile(path.join(inDir, ".skill-base", "run.json"), JSON.stringify({ v: 1, id: "a".repeat(32), mode: "run" }));
    const { supervise } = await import("../worker/supervisor.ts");
    const { FileWorker } = await import("../src/worker.ts");
    const outDir = await tempDir();
    const ctlDir = await tempDir();
    const controller = new AbortController();
    let idle!: () => void;
    const ready = new Promise<void>((resolve) => (idle = resolve));
    const running = supervise({ inDir, outDir, ctlDir, tmpDir: null, scratchDirs: [], runAs: null, sysvIpc: false, commands: { run: [node, script, marks] }, timeoutMs: 5_000, pollMs: 10, env: {}, sweep: false, signal: controller.signal, onIdle: idle });
    await ready;
    // the loop is alive: the next request runs, and only it (the old one never ran)
    const worker = new FileWorker({ inDir, outDir, ctlDir, timeoutMs: 5_000, graceMs: TEST_GRACE_MS, pollMs: 10 });
    expect(await worker.run("run")).toMatchObject({ ok: true, exitCode: 0 });
    controller.abort();
    await running;
    expect(await readFile(path.join(marks, "runs"), "utf8")).toBe("x");
  });

  it("waits, by default, longer than the supervisor can take after the time limit, within the call's own limit", () => {
    // after the command's limit the supervisor still polls, cleans up before and after (each bounded):
    // a worker that ran out of time is reported as such, never as a no-answer, and holds the slot until then
    expect(DEFAULT_GRACE_MS).toBeGreaterThanOrEqual(POLL_MS + 2 * CLEAN_TIMEOUT_MS + 1_000);
    const config = GateConfigSchema.parse({ skill: "x", version: "1", driver: "single", outputs: {} });
    expect(config.worker.timeoutMs + DEFAULT_GRACE_MS).toBeLessThan(config.requestTimeoutMs);
    // and in every shipped skill: one worker run that ran out of time is reported within the call's
    // limit. (video-cut runs the worker twice, analyze then render: its two runs together are not
    // bounded by its requestTimeoutMs, a gap listed for the team in docs/ai/journal/2026-12-04-flaky.md.)
    const skillsDir = path.join(import.meta.dirname, "../../../skills");
    const shipped = readdirSync(skillsDir).filter((name) => existsSync(path.join(skillsDir, name, "machine", "gate.json")));
    expect(shipped.length).toBeGreaterThan(0);
    for (const name of shipped) {
      const skill = GateConfigSchema.parse(JSON.parse(readFileSync(path.join(skillsDir, name, "machine", "gate.json"), "utf8")));
      expect(skill.worker.timeoutMs + DEFAULT_GRACE_MS, name).toBeLessThan(skill.requestTimeoutMs);
    }
  });

  it("gives no-answer when no supervisor answers within the time limit and the grace", async () => {
    const { FileWorker } = await import("../src/worker.ts");
    const worker = new FileWorker({ inDir: await tempDir(), outDir: await tempDir(), ctlDir: await tempDir(), timeoutMs: 100, graceMs: 100, pollMs: 10 });
    expect(await worker.run("run")).toEqual({ ok: false, reason: "no-answer" });
  });

  it("reads outputs only as plain files under their limit, never through a link", async () => {
    const dir = await tempDir();
    await writeFile(path.join(dir, "big.bin"), Buffer.alloc(200));
    await writeFile(path.join(dir, "secret"), "gate file");
    await symlink(path.join(dir, "secret"), path.join(dir, "link.txt"));
    await mkdir(path.join(dir, "folder"));
    await expect(readOutputFile(dir, "big.bin", 100)).rejects.toBeInstanceOf(OutputError);
    await expect(readOutputFile(dir, "link.txt", 100)).rejects.toThrow(/not a plain file/);
    await expect(readOutputFile(dir, "folder", 100)).rejects.toThrow(/not a plain file/);
    await expect(readOutputFile(dir, "missing", 100)).rejects.toThrow(/missing/);
    await expect(readOutputFile(dir, "../secret", 100)).rejects.toThrow(/unsafe/);
    await expect(writeInputFile(dir, "../x", new Uint8Array())).rejects.toThrow(/unsafe/);
    // an input never overwrites what is there, links included
    await expect(writeInputFile(dir, "link.txt", new Uint8Array([1]))).rejects.toThrow();
    expect(await readFile(path.join(dir, "secret"), "utf8")).toBe("gate file");
  });

  it("reads the done report in the supervisor's folder only, never in /out nor through a link", async () => {
    const { FileWorker } = await import("../src/worker.ts");
    const inDir = await tempDir();
    const outDir = await tempDir();
    const ctlDir = await tempDir();
    const elsewhere = await tempDir();
    await mkdir(path.join(outDir, ".skill-base"));
    // no supervisor here: the gate polls /ctl until the time limit plus the grace (1.2 s), with the forged reports in place
    const worker = new FileWorker({ inDir, outDir, ctlDir, timeoutMs: 1_000, graceMs: 200, pollMs: 10 });
    const running = worker.run("run");
    let settled = false;
    void running.then(() => (settled = true));
    await waitForFile(path.join(inDir, ".skill-base", "run.json"));
    const request = JSON.parse(await readFile(path.join(inDir, ".skill-base", "run.json"), "utf8")) as { id: string };
    const forged = JSON.stringify({ v: 1, id: request.id, mode: "run", exitCode: 0, signal: null, timedOut: false, ms: 1 });
    // forged reports in /out (old place) and behind a link in /ctl: never read
    await writeFile(path.join(outDir, ".skill-base", `done-${request.id}.json`), forged);
    await writeFile(path.join(outDir, `done-${request.id}.json`), forged);
    await writeFile(path.join(elsewhere, "report.json"), forged);
    await symlink(path.join(elsewhere, "report.json"), path.join(ctlDir, `done-${request.id}.json`));
    // the gate was still polling once every forged report was in place (else this tested nothing)
    expect(settled, "the gate answered before the forged reports were written").toBe(false);
    expect(await running).toEqual({ ok: false, reason: "no-answer" });
  });

  it("parses only well-formed run requests", () => {
    expect(parseRunRequest(JSON.stringify({ v: 1, id: "0".repeat(32), mode: "analyze" }))).toEqual({ v: 1, id: "0".repeat(32), mode: "analyze" });
    for (const bad of ["{", "null", JSON.stringify({ v: 2, id: "0".repeat(32), mode: "run" }), JSON.stringify({ v: 1, id: "../x", mode: "run" }), JSON.stringify({ v: 1, id: "0".repeat(32), mode: "Run;rm" })]) {
      expect(parseRunRequest(bad)).toBeNull();
    }
  });

  it("sweeps processes only inside a container (PID 1, or Docker's init as PID 1)", () => {
    expect(canSweep(1, () => null)).toBe(true);
    expect(canSweep(4242, () => "docker-init")).toBe(true);
    expect(canSweep(4242, () => "tini")).toBe(true);
    expect(canSweep(4242, () => "systemd")).toBe(false);
    expect(canSweep(4242, () => null)).toBe(false);
    // this workstation or CI runner is never a container's namespace for the test process
    expect(canSweep()).toBe(process.pid === 1);
    // and outside one, the environment cannot turn the sweep or the user switch on
    const options = optionsFromEnv({ SKILL_WORKER_COMMANDS: JSON.stringify({ run: ["true"] }), SKILL_WORKER_SWEEP: "1" });
    if (!canSweep()) expect(options).toMatchObject({ sweep: false, tmpDir: null, runAs: null, sysvIpc: false, scratchDirs: [], ctlDir: "/ctl" });
  });

  it("refuses malformed command settings", () => {
    expect(() => optionsFromEnv({})).toThrow(/SKILL_WORKER_COMMANDS/);
    expect(() => optionsFromEnv({ SKILL_WORKER_COMMANDS: JSON.stringify({ run: "sh -c x" }) })).toThrow(/argument array/);
    expect(() => optionsFromEnv({ SKILL_WORKER_COMMANDS: JSON.stringify({ run: ["x"] }), SKILL_WORKER_TIMEOUT_MS: "5" })).toThrow(/TIMEOUT/);
    // the command's own settings cannot name the supervisor's
    expect(() => optionsFromEnv({ SKILL_WORKER_COMMANDS: JSON.stringify({ run: ["x"] }), SKILL_WORKER_ENV: JSON.stringify({ SKILL_WORKER_SWEEP: "0" }) })).toThrow(/not allowed/);
    expect(() => optionsFromEnv({ SKILL_WORKER_COMMANDS: JSON.stringify({ run: ["x"] }), SKILL_WORKER_ENV: JSON.stringify({ "lower case": "x" }) })).toThrow(/not allowed/);
  });
});

describe("the worker slot", () => {
  it("runs one call at a time, keeps the slot until the work ends, and refuses beyond the queue", async () => {
    const slot = new WorkerSlot({ maxWaiting: 1 });
    const order: string[] = [];
    let release!: () => void;
    const first = slot.use(async () => {
      order.push("first start");
      await new Promise<void>((r) => (release = r));
      order.push("first end");
    });
    const second = slot.use(async () => {
      order.push("second");
    });
    await expect(slot.use(async () => {})).rejects.toBeInstanceOf(SlotBusyError);
    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual(["first start"]);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["first start", "first end", "second"]);
  });
});

/** A supervisor whose command line names its own folders. */
function startWorkerFor(script: string, mode: string, timeoutMs = 20_000) {
  return startWorker(({ inDir, outDir, tmpDir }) => ({ [mode]: [node, script, mode, inDir, outDir, tmpDir] }), { timeoutMs });
}

/**
 * True once `pid` is gone or a zombie (dead, waiting to be reaped by init), polling: SIGKILL is
 * delivered at once, but the kernel ends the process and init reaps the orphan a little later.
 * False if it still runs after `ms`. Only "no such process" counts as gone: any other error (no
 * `ps` in the image, for example) fails the test rather than passing it without checking.
 */
async function waitUntilGone(pid: number, ms = 10_000): Promise<boolean> {
  const until = Date.now() + ms;
  for (;;) {
    if (!processExists(pid) || processState(pid)?.startsWith("Z")) return true;
    if (Date.now() > until) return false;
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Whether `pid` exists (a zombie included): signal 0 checks without sending anything. */
function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return false;
    if (code === "EPERM") return true; // it exists, under another user
    throw error;
  }
}

/** The `ps` state of `pid` (`Z…` for a zombie), or null if it ended meanwhile; throws if `ps` cannot run. */
function processState(pid: number): string | null {
  try {
    return execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).trim();
  } catch (error) {
    // ps exits with status 1 when there is no such process; anything else (ENOENT: no ps) is an error
    if ((error as { status?: number | null }).status === 1) return null;
    throw error;
  }
}
