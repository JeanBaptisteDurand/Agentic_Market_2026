import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { canSweep, optionsFromEnv, parseRunRequest } from "../worker/supervisor.ts";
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
    // a stray file in /out does not survive into the next command
    await writeFile(path.join(w.outDir, "stale.txt"), "from the last call");
    await w.worker.clear();
    await writeInputFile(w.inDir, "a.txt", new TextEncoder().encode("again"));
    const second = await w.worker.run("run");
    expect(second).toMatchObject({ ok: true, exitCode: 0 });
    expect((await readdir(w.outDir)).sort()).toEqual([".skill-base", "b.txt"]);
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
    const running = supervise({ inDir, outDir, tmpDir: null, commands: { run: [node, script, "run", inDir, outDir] }, timeoutMs: 5_000, pollMs: 10, env: {}, sweep: false, signal: controller.signal });
    await new Promise((r) => setTimeout(r, 200));
    controller.abort();
    await running;
    expect(await readdir(outDir)).toEqual([]);
  });

  it("gives no-answer when no supervisor answers within the time limit and the grace", async () => {
    const { FileWorker } = await import("../src/worker.ts");
    const worker = new FileWorker({ inDir: await tempDir(), outDir: await tempDir(), timeoutMs: 100, graceMs: 100, pollMs: 10 });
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

  it("never follows a link the worker put in place of the control folder", async () => {
    const { FileWorker } = await import("../src/worker.ts");
    const inDir = await tempDir();
    const outDir = await tempDir();
    const elsewhere = await tempDir();
    await symlink(elsewhere, path.join(outDir, ".skill-base"));
    const worker = new FileWorker({ inDir, outDir, timeoutMs: 300, graceMs: 100, pollMs: 10 });
    const running = worker.run("run");
    // a forged done report where the link points: it is never read
    await new Promise((r) => setTimeout(r, 30));
    const request = JSON.parse(await readFile(path.join(inDir, ".skill-base", "run.json"), "utf8")) as { id: string };
    await writeFile(path.join(elsewhere, `done-${request.id}.json`), JSON.stringify({ v: 1, id: request.id, mode: "run", exitCode: 0, signal: null, timedOut: false, ms: 1 }));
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
    // and outside one, the environment cannot turn the sweep or the /tmp emptying on
    const options = optionsFromEnv({ SKILL_WORKER_COMMANDS: JSON.stringify({ run: ["true"] }), SKILL_WORKER_SWEEP: "1" });
    expect(options.sweep).toBe(canSweep());
    expect(options.tmpDir).toBe(canSweep() ? "/tmp" : null);
  });

  it("refuses malformed command settings", () => {
    expect(() => optionsFromEnv({})).toThrow(/SKILL_WORKER_COMMANDS/);
    expect(() => optionsFromEnv({ SKILL_WORKER_COMMANDS: JSON.stringify({ run: "sh -c x" }) })).toThrow(/argument array/);
    expect(() => optionsFromEnv({ SKILL_WORKER_COMMANDS: JSON.stringify({ run: ["x"] }), SKILL_WORKER_TIMEOUT_MS: "5" })).toThrow(/TIMEOUT/);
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
