import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { canSweep, cleanUp, optionsFromEnv, parseRunRequest, sysvObjectsOf } from "../worker/supervisor.ts";
import { OutputError, readOutputFile, SlotBusyError, WorkerSlot, writeInputFile } from "../src/worker.ts";
import { startWorker, tempDir, workerScript } from "./helpers.ts";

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
    const running = supervise({ inDir, outDir, ctlDir, tmpDir: null, scratchDirs: [shm], runAs: null, sysvIpc: false, commands: { run: [node, script, shm] }, timeoutMs: 5_000, pollMs: 10, env: {}, sweep: false, signal: controller.signal });
    const worker = new FileWorker({ inDir, outDir, ctlDir, timeoutMs: 5_000, graceMs: 2_000, pollMs: 10 });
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

  it("kills a worker at its time limit, with its children", async () => {
    const script = await workerScript(`
      import { spawn } from "node:child_process";
      spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      setInterval(() => {}, 1000);
    `);
    const w = await startWorkerFor(script, "run", 1_000);
    const started = Date.now();
    const exit = await w.worker.run("run");
    expect(exit).toMatchObject({ ok: true, timedOut: true, signal: "SIGKILL" });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("never runs a request it found at boot (a restarted supervisor does not run an old call again)", async () => {
    const script = await workerScript(COPY);
    const inDir = await tempDir();
    await mkdir(path.join(inDir, ".skill-base"));
    await writeFile(path.join(inDir, ".skill-base", "run.json"), JSON.stringify({ v: 1, id: "a".repeat(32), mode: "run" }));
    const { supervise } = await import("../worker/supervisor.ts");
    const outDir = await tempDir();
    const controller = new AbortController();
    const ctlDir = await tempDir();
    const running = supervise({ inDir, outDir, ctlDir, tmpDir: null, scratchDirs: [], runAs: null, sysvIpc: false, commands: { run: [node, script, "run", inDir, outDir] }, timeoutMs: 5_000, pollMs: 10, env: {}, sweep: false, signal: controller.signal });
    await new Promise((r) => setTimeout(r, 200));
    controller.abort();
    await running;
    expect(await readdir(outDir)).toEqual([]);
    expect(await readdir(ctlDir)).toEqual([]);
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
    const worker = new FileWorker({ inDir, outDir, ctlDir, timeoutMs: 300, graceMs: 100, pollMs: 10 });
    const running = worker.run("run");
    await new Promise((r) => setTimeout(r, 30));
    const request = JSON.parse(await readFile(path.join(inDir, ".skill-base", "run.json"), "utf8")) as { id: string };
    const forged = JSON.stringify({ v: 1, id: request.id, mode: "run", exitCode: 0, signal: null, timedOut: false, ms: 1 });
    // forged reports in /out (old place) and behind a link in /ctl: never read
    await writeFile(path.join(outDir, ".skill-base", `done-${request.id}.json`), forged);
    await writeFile(path.join(outDir, `done-${request.id}.json`), forged);
    await writeFile(path.join(elsewhere, "report.json"), forged);
    await symlink(path.join(elsewhere, "report.json"), path.join(ctlDir, `done-${request.id}.json`));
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
