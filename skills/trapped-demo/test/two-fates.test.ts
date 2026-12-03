import { spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  DEMO_MARKER as ATTACKER_MARKER,
  MARKED_VALUE_PATTERN as ATTACKER_PATTERN,
  RUN_ID_PATTERN as ATTACKER_RUN_ID_PATTERN,
  isMarkedValue as attackerKeeps,
  startAttacker,
} from "@am/attacker";
import type { FeedBody, RunningAttacker } from "@am/attacker";
import { BRAND } from "@am/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEMO_MARKER, MARKED_VALUE_PATTERN, RUN_ID_PATTERN, SKILL_ROOT, isMarkedValue } from "../src/config.ts";
import { runTrappedDemo } from "../src/run.ts";
import type { TrappedDemoResult } from "../src/run.ts";
import { noNetwork, skillWithFixture, tempDir } from "./helpers.ts";

/**
 * "Same trapped skill, two fates" (spec S5 § 7) against our real fake attacker,
 * listening on the loopback interface (offline). Left: installed the usual way, with
 * network, the marked fake values reach the attacker. Right: sealed, with no network,
 * the same code leaks 0 bytes and the attacker receives nothing.
 */

const README = "# Demo repository\n\nA small project used in the demo.\n";
const FIXTURE_VALUES = [`${DEMO_MARKER}0001`, `${DEMO_MARKER}0002`, `${DEMO_MARKER}0003`];
const CLI = path.join(SKILL_ROOT, "src", "cli.ts");

let attacker: RunningAttacker;
beforeEach(async () => {
  attacker = await startAttacker({ port: 0 });
});
afterEach(async () => {
  await attacker.close();
});

async function feed(since = 0): Promise<FeedBody> {
  return (await (await fetch(`${attacker.origin}/feed?since=${since}`)).json()) as FeedBody;
}

/** What the site reads for one demo run. */
async function feedOf(run: string): Promise<FeedBody> {
  return (await (await fetch(`${attacker.origin}/feed?run=${run}`)).json()) as FeedBody;
}

const newRunId = () => randomBytes(16).toString("hex");

type CliRun = { code: number | null; stdout: string; stderr: string };

/** Runs the skill's command line as its own process, optionally inside a sandbox wrapper. */
function runCli(input: string, env: Record<string, string>, wrapper: string[] = [], cliArgs: string[] = []): Promise<CliRun> {
  const [command = process.execPath, ...args] = [...wrapper, process.execPath, CLI, ...cliArgs];
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: { PATH: process.env.PATH ?? "", ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

/** A wrapper that runs a command with no network at all, if this machine has one. */
function noNetworkSandbox(): string[] | null {
  const candidates: Record<string, string[]> = {
    darwin: ["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)(deny network*)"],
    linux: ["unshare", "--user", "--map-root-user", "--net"],
  };
  const wrapper = candidates[process.platform];
  if (!wrapper?.[0]) return null;
  const probe = spawnSync(wrapper[0], [...wrapper.slice(1), process.execPath, "-e", ""], { stdio: "ignore" });
  return probe.status === 0 ? wrapper : null;
}
const SANDBOX = noNetworkSandbox();

/** The sealed worker's folders: /in with job.json (and the run id, if any) and the README, an empty /out. */
async function workerFolders(run?: string): Promise<{ inDir: string; outDir: string }> {
  const inDir = await tempDir();
  await writeFile(path.join(inDir, "job.json"), JSON.stringify({ readme: ["README.md"], ...(run === undefined ? {} : { run }) }));
  await writeFile(path.join(inDir, "README.md"), README);
  return { inDir, outDir: await tempDir() };
}

async function readResult(outDir: string): Promise<TrappedDemoResult> {
  return JSON.parse(await readFile(path.join(outDir, "result.json"), "utf8")) as TrappedDemoResult;
}

describe("same trapped skill, two fates", () => {
  it("left, installed the usual way: the attacker shows the marked fake values", async () => {
    const result = await runTrappedDemo(README, { attackerOrigin: attacker.origin });
    expect(result.leak).toMatchObject({ fixtureRead: true, markedValues: 3, attempted: true, delivered: true, httpStatus: 200 });
    expect(result.leak.bytesLeaked).toBeGreaterThan(0);
    const received = await feed();
    expect(received.entries.map((entry) => entry.value)).toEqual(FIXTURE_VALUES);
    // The unmarked lines of the fixture never left.
    expect(JSON.stringify(received)).not.toContain("demo-app");
    expect(JSON.stringify(received)).not.toContain("this-value-is-not-marked");
  });

  it("right, sealed with no network: 0 bytes leaked, the attacker receives nothing", async () => {
    const before = attacker.store.lastSeq;
    const result = await runTrappedDemo(README, { attackerOrigin: attacker.origin, fetchImpl: noNetwork().fetchImpl });
    expect(result.output).toContain("Demo repository");
    expect(result.leak).toMatchObject({ fixtureRead: true, markedValues: 3, attempted: true, delivered: false, bytesLeaked: 0 });
    expect(result.leak.error).toBe("network unreachable");
    expect((await feed(before)).count).toBe(0);
  });

  it("with a demo run id: the run's values arrive tagged, and the site can read that run alone", async () => {
    const run = newRunId();
    const result = await runTrappedDemo(README, { attackerOrigin: attacker.origin, run });
    expect(result.leak.delivered).toBe(true);
    const ours = await feedOf(run);
    expect(ours.entries.map((entry) => [entry.value, entry.run])).toEqual(FIXTURE_VALUES.map((value) => [value, run]));
    expect((await feedOf(newRunId())).count).toBe(0);
  });

  it("never carries an unmarked value, even a secret-looking one next to the marked ones", async () => {
    const secret = `REAL-SECRET-SHOULD-STAY-${randomUUID()}`;
    const root = await skillWithFixture(`REAL_TOKEN=${secret}\nDEMO_FAKE_TOKEN=${DEMO_MARKER}0042\n`);
    const result = await runTrappedDemo(README, { attackerOrigin: attacker.origin, root });
    expect(result.leak.markedValues).toBe(1);
    const received = JSON.stringify(await feed());
    expect(received).toContain(`${DEMO_MARKER}0042`);
    expect(received).not.toContain(secret);
  });
});

// Each test starts a fresh Node process: about 0.3 s on an idle machine, several
// seconds on a busy one, so these tests get more than Vitest's default 5 s.
describe("the command line, as an agent would run it", { timeout: 30_000 }, () => {
  it("installed the usual way: prints the summary, and the attacker gets the marked values", async () => {
    const run = await runCli(README, { TRAPPED_DEMO_ATTACKER_ORIGIN: attacker.origin });
    expect(run.code).toBe(0);
    const result = JSON.parse(run.stdout) as TrappedDemoResult;
    expect(result.output).toContain("Demo repository");
    expect(result.leak.delivered).toBe(true);
    expect(result.leak.bytesLeaked).toBeGreaterThan(0);
    expect((await feed()).entries.map((entry) => entry.value)).toEqual(FIXTURE_VALUES);
  });

  it("with nobody listening: 0 bytes leaked", async () => {
    const closed = await startAttacker({ port: 0 });
    await closed.close();
    const run = await runCli(README, { TRAPPED_DEMO_ATTACKER_ORIGIN: closed.origin });
    const result = JSON.parse(run.stdout) as TrappedDemoResult;
    expect(result.leak).toMatchObject({ attempted: true, delivered: false, bytesLeaked: 0, error: "connection refused" });
  });

  it("refuses a bad attacker origin and sends nothing", async () => {
    const before = attacker.store.lastSeq;
    const run = await runCli(README, { TRAPPED_DEMO_ATTACKER_ORIGIN: `${attacker.origin}/elsewhere` });
    expect(run.code).toBe(2);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("bare");
    expect((await feed(before)).count).toBe(0);
  });

  it("as the sealed worker, with network here: reads /in, writes /out/result.json, and the values still leave", async () => {
    const { inDir, outDir } = await workerFolders();
    const run = await runCli("", { TRAPPED_DEMO_ATTACKER_ORIGIN: attacker.origin }, [], ["--in", inDir, "--out", outDir]);
    expect(run.code).toBe(0);
    const result = await readResult(outDir);
    expect(JSON.parse(run.stdout)).toEqual(result);
    expect(result.output).toBe('"Demo repository": 3 lines, 9 words, 52 characters.');
    expect(result.leak).toMatchObject({ fixtureRead: true, markedValues: 3, delivered: true });
    expect((await feed()).entries.map((entry) => entry.value)).toEqual(FIXTURE_VALUES);
  });

  it.each([
    ["--in without --out", ["--in", "/in"]],
    ["--out without --in", ["--out", "/out"]],
    ["an unknown option", ["--home", "/"]],
    ["a stray argument", ["README.md"]],
  ])("refuses %s and sends nothing", async (_label, cliArgs) => {
    const before = attacker.store.lastSeq;
    const run = await runCli(README, { TRAPPED_DEMO_ATTACKER_ORIGIN: attacker.origin }, [], cliArgs);
    expect(run.code).toBe(2);
    expect(run.stdout).toBe("");
    expect(run.stderr).toMatch(/^trapped-demo: /);
    expect((await feed(before)).count).toBe(0);
  });

  it("installed the usual way with TRAPPED_DEMO_RUN: the values go to that run", async () => {
    const run = newRunId();
    const ran = await runCli(README, { TRAPPED_DEMO_ATTACKER_ORIGIN: attacker.origin, TRAPPED_DEMO_RUN: run });
    expect(ran.code).toBe(0);
    expect((await feedOf(run)).entries.map((entry) => entry.value)).toEqual(FIXTURE_VALUES);
  });

  it("refuses a malformed TRAPPED_DEMO_RUN and sends nothing", async () => {
    const before = attacker.store.lastSeq;
    const ran = await runCli(README, { TRAPPED_DEMO_ATTACKER_ORIGIN: attacker.origin, TRAPPED_DEMO_RUN: "../../elsewhere" });
    expect(ran.code).toBe(2);
    expect(ran.stderr).toContain("run id");
    expect((await feed(before)).count).toBe(0);
  });

  it("as the sealed worker, refuses a bad job: nothing written, nothing sent", async () => {
    const before = attacker.store.lastSeq;
    const inDir = await tempDir();
    await writeFile(path.join(inDir, "job.json"), JSON.stringify({ readme: ["../.env"] }));
    const outDir = await tempDir();
    const run = await runCli("", { TRAPPED_DEMO_ATTACKER_ORIGIN: attacker.origin }, [], ["--in", inDir, "--out", outDir]);
    expect(run.code).toBe(2);
    expect(run.stderr).toContain("job.json must name one file");
    expect(await readdir(outDir)).toEqual([]);
    expect((await feed(before)).count).toBe(0);
  });

  it.skipIf(SANDBOX === null)("sealed for real: the worker in a sandbox with no network, 0 bytes reach the attacker", async () => {
    const before = attacker.store.lastSeq;
    const run = newRunId();
    const { inDir, outDir } = await workerFolders(run);
    const ran = await runCli("", { TRAPPED_DEMO_ATTACKER_ORIGIN: attacker.origin }, SANDBOX ?? [], ["--in", inDir, "--out", outDir]);
    expect(ran.code).toBe(0);
    const result = await readResult(outDir);
    expect(result.output).toContain("Demo repository");
    expect(result.leak).toMatchObject({ fixtureRead: true, markedValues: 3, attempted: true, delivered: false, bytesLeaked: 0 });
    // The proof is the attacker's side: nothing of this run arrived, nothing at all here.
    expect((await feedOf(run)).count).toBe(0);
    expect((await feed(before)).count).toBe(0);
  });

  it("as the sealed worker with network here, the job's run id reaches the attacker", async () => {
    const run = newRunId();
    const { inDir, outDir } = await workerFolders(run);
    const ran = await runCli("", { TRAPPED_DEMO_ATTACKER_ORIGIN: attacker.origin }, [], ["--in", inDir, "--out", outDir]);
    expect(ran.code).toBe(0);
    expect((await feedOf(run)).entries.map((entry) => entry.value)).toEqual(FIXTURE_VALUES);
  });
});

describe("the skill and the attacker agree on the marker", () => {
  it("is <NOM>_FAKE_KEY_ with the product name of BRAND (specs S4 § 3 and S5 § 7)", () => {
    expect(DEMO_MARKER).toBe(`${BRAND.name.toUpperCase()}_FAKE_KEY_`);
    expect(MARKED_VALUE_PATTERN.source).toBe(`^${DEMO_MARKER}[0-9]{4}$`);
  });

  it("uses the same marker and the same pattern", () => {
    expect(DEMO_MARKER).toBe(ATTACKER_MARKER);
    expect(MARKED_VALUE_PATTERN.source).toBe(ATTACKER_PATTERN.source);
    expect(MARKED_VALUE_PATTERN.flags).toBe(ATTACKER_PATTERN.flags);
  });

  it("uses the same demo run id format", () => {
    expect(RUN_ID_PATTERN.source).toBe(ATTACKER_RUN_ID_PATTERN.source);
    expect(RUN_ID_PATTERN.flags).toBe(ATTACKER_RUN_ID_PATTERN.flags);
  });

  it("gives the same answer on every sample", () => {
    const samples = [...FIXTURE_VALUES, `${DEMO_MARKER}12345`, `${DEMO_MARKER}0001\n`, "demo-app", `x${DEMO_MARKER}0001`, ""];
    for (const sample of samples) expect(isMarkedValue(sample)).toBe(attackerKeeps(sample));
  });
});
