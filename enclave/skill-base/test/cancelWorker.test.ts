/**
 * A cut call's worker is stopped (security review 2, goal 6, "What remains": "a cut call's worker is
 * not stopped"). When the kit cuts a call (its deadline: the request limit, or the payment's window),
 * the gate answered at once (`raceAbort`) but the worker ran on to its own time limit, holding the
 * machine's only worker: a credit call cut at its request limit kept every other payer at `503 busy`
 * for the rest of the worker's time (up to 300 s), counted only against its own payer.
 *
 * Now the gate writes `/in/.skill-base/cancel.json` (`{ v: 1, id }`) when the call's signal aborts;
 * the supervisor reads it at each poll while the command runs, kills its process group, cleans up and
 * reports (`cancelled: true`), and the slot is freed for the next call.
 *
 * On the code before the fix: the worker's process was still alive seconds after the cut (until its
 * 20 s limit), and the next call was refused `busy`.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { sealInnerRequest, type Machine } from "@am/enclave-kit";
import { payFor } from "@am/enclave-kit/testing";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { decodeSkillCreditToken, skillCreditProofMessage, type SkillCreditPurchase } from "../src/credit.ts";
import { createSkillTestMachine, echoSkill, fakeReads, fileEntry, onCleanup, startWorker, tempDir, workerScript } from "./helpers.ts";

const node = process.execPath;
// Remix's public test account #0, the payer the mock directory knows (0.0.8001): not a secret.
const PAYER = privateKeyToAccount("0x503f38a9c967ed597e47fe25643985f032b072db8075426a92110f82df48dfcb");

/** Copies its input, or, for a text starting with "hang", writes its pid and sleeps far past every limit (ignoring every signal it can). */
const HANGING = `
import { readFileSync, writeFileSync } from "node:fs";
const [inDir, outDir, pidDir] = process.argv.slice(2);
const job = JSON.parse(readFileSync(inDir + "/job.json", "utf8"));
const text = readFileSync(inDir + "/" + job.docs[0], "utf8");
if (text.startsWith("hang")) {
  process.on("SIGTERM", () => {});
  writeFileSync(pidDir + "/pid", String(process.pid));
  await new Promise((r) => setTimeout(r, 60_000));
}
writeFileSync(outDir + "/copy.txt", text);
`;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function pidIn(dir: string): Promise<number> {
  for (let i = 0; i < 400; i++) {
    const text = await readFile(path.join(dir, "pid"), "utf8").catch(() => null);
    if (text !== null && text !== "") {
      const pid = Number(text);
      onCleanup(() => {
        if (alive(pid)) process.kill(pid, "SIGKILL");
      });
      return pid;
    }
    await delay(10);
  }
  throw new Error("the worker never started");
}

async function deadWithin(pid: number, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!alive(pid)) return true;
    await delay(20);
  }
  return !alive(pid);
}

describe("the supervisor stops a run the gate gave up on", () => {
  it("kills the command's process group at the next poll and reports the run as cancelled", async () => {
    const pidDir = await tempDir("skill-base-pid-");
    const script = await workerScript(`
import { writeFileSync } from "node:fs";
process.on("SIGTERM", () => {});
writeFileSync(process.argv[2] + "/pid", String(process.pid));
await new Promise((r) => setTimeout(r, 60_000));
`);
    const { worker } = await startWorker({ run: [node, script, pidDir] }, { timeoutMs: 20_000 });
    const controller = new AbortController();
    const started = Date.now();
    const run = worker.run("run", controller.signal);
    const pid = await pidIn(pidDir);
    controller.abort();
    const exit = await run;
    expect(exit).toMatchObject({ ok: true, cancelled: true, timedOut: false });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(await deadWithin(pid, 1_000)).toBe(true);
  });

  it("a run whose signal had already aborted is cancelled too; a run left alone is not", async () => {
    const script = await workerScript(`process.exit(0);`);
    const { worker } = await startWorker({ run: [node, script] });
    const controller = new AbortController();
    controller.abort();
    expect(await worker.run("run", controller.signal)).toMatchObject({ ok: true, cancelled: true });
    const plain = await worker.run("run", new AbortController().signal);
    expect(plain).toMatchObject({ ok: true, exitCode: 0 });
    expect(plain.ok && plain.cancelled).toBeFalsy();
  });
});

describe("a credit call cut at its request limit frees the machine's worker", () => {
  it("the worker is stopped at the cut, and the next payer's call is served, not refused busy", { timeout: 30_000 }, async () => {
    const pidDir = await tempDir("skill-base-pid-");
    const skill = echoSkill({ requestTimeoutMs: 5_000, worker: { timeoutMs: 20_000, mode: "run" } });
    const script = await workerScript(HANGING);
    const t = await createSkillTestMachine({ skill, commands: ({ inDir, outDir }) => ({ run: [node, script, inDir, outDir, pidDir] }), reads: fakeReads({ manifestHash: skill.manifestHash }) });
    for (let i = 0; i < 400 && !t.machine.admitted; i++) await delay(5);

    const hung = runWithCredit(t.machine, runBody("hang on"), await tokenOf(t.machine));
    const pid = await pidIn(pidDir);
    const cut = await hung;
    expect(cut.inner?.status).toBe(504);
    // stopped at the cut, not at the worker's own 20 s limit
    expect(await deadWithin(pid, 2_000)).toBe(true);
    await delay(300);
    const next = await runWithCredit(t.machine, runBody("hello"), await tokenOf(t.machine));
    expect(next.inner?.status).toBe(200);
    // the cut call was not charged: one credit spent, the other given back
    await t.splitter.flush();
    expect(t.splitter.history).toHaveLength(1);
  });
});

const runBody = (text: string) => ({ skill: "echo-skill", version: "1.0.0", inputs: { docs: [fileEntry("notes.txt", "text/plain", text)], note: "n" } });

async function tokenOf(machine: Machine): Promise<string> {
  const ask = (headers: Record<string, string> = {}) => machine.app.request("/v1/credits", { method: "POST", body: "{}", headers: { "content-type": "application/json", ...headers } });
  const required = await ask();
  expect(required.status).toBe(402);
  const bought = await ask({ "payment-signature": payFor(required).header });
  expect(bought.status).toBe(200);
  return ((await bought.json()) as SkillCreditPurchase).token;
}

async function runWithCredit(machine: Machine, body: unknown, token: string) {
  const id = decodeSkillCreditToken(token)?.id ?? "0".repeat(32);
  const proof = await PAYER.signMessage({ message: skillCreditProofMessage(id, body) });
  const sealed = await sealInnerRequest(machine.keys.hpke.publicKey, { path: "/run", body, headers: { "x-credit-token": token, "x-credit-proof": proof } });
  const response = await machine.app.request("/sealed/v1", { method: "POST", body: sealed.message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream" } });
  const inner = response.status === 200 ? await sealed.openResponse(new Uint8Array(await response.arrayBuffer())) : null;
  return { response, inner };
}
