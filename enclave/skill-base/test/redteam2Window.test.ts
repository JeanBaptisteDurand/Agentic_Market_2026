/**
 * Red team, second round, goal 6 (docs/security-review-2.md): the time limits and the payment
 * window of a paid skill call (PR 67), on the skill gate.
 *
 * G1: a call paid per call in x402 whose payment's window cannot cover the skill's worst case.
 * The kit stops the call at the window less the settlement margin (inner `504`, nothing charged,
 * nothing counted against the payer), but the skill's worker is not stopped: it runs to its end,
 * holding the machine's one worker. A payer that signs its transfer with a valid start in the past
 * (any valid start it likes) gets work for nothing, and holds the worker again at once with the
 * next one; on video-cut, whose worst case (232 s) passes every window (97 s), a payment of any
 * age starts work that may be cut. The gate now refuses such a call before any work (inner `402`,
 * nothing charged): buy a prepaid credit, which has the skill's whole request limit.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { AccountId, PrivateKey, Timestamp, TokenId, TransactionId, TransferTransaction } from "@hiero-ledger/sdk";
import { SETTLEMENT_MARGIN_MS, sealInnerRequest, type Machine } from "@am/enclave-kit";
import { payFor } from "@am/enclave-kit/testing";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { decodeSkillCreditToken, skillCreditProofMessage, type SkillCreditPurchase } from "../src/credit.ts";
import { createSkillTestMachine, echoSkill, fakeReads, fileEntry, tempDir, workerScript } from "./helpers.ts";

const node = process.execPath;
// Remix's public test account, the payer the mock directory knows (0.0.8001): not a secret.
const PAYER = privateKeyToAccount("0x503f38a9c967ed597e47fe25643985f032b072db8075426a92110f82df48dfcb");

/** The echo worker, counting its runs in `<dir>/runs`; "slow" works 4 s first. */
async function countingMachine(config: Record<string, unknown> = {}) {
  const dir = await tempDir("skill-base-runs-");
  const script = await workerScript(`
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const [inDir, outDir] = process.argv.slice(2);
appendFileSync(${JSON.stringify(path.join(dir, "runs"))}, "run\\n");
const job = JSON.parse(readFileSync(inDir + "/job.json", "utf8"));
const text = readFileSync(inDir + "/" + job.docs[0], "utf8");
if (text === "slow") await new Promise((r) => setTimeout(r, 4000));
writeFileSync(outDir + "/copy.txt", text);
`);
  const skill = echoSkill(config);
  const t = await createSkillTestMachine({ skill, commands: ({ inDir, outDir }) => ({ run: [node, script, inDir, outDir] }), reads: fakeReads({ manifestHash: skill.manifestHash }) });
  const runs = async () => (await readFile(path.join(dir, "runs"), "utf8").catch(() => "")).split("\n").filter((l) => l !== "").length;
  return { ...t, runs };
}

const runBody = (text: string) => ({ skill: "echo-skill", version: "1.0.0", inputs: { docs: [fileEntry("notes.txt", "text/plain", text)], note: "n" } });

/** A payer's signed USDC transfer valid until `validUntil` (ms): the payer picks its valid start. */
async function transferValidUntil(validUntil: number, payer = "0.0.8001"): Promise<string> {
  const usdc = TokenId.fromString("0.0.429274");
  const tx = new TransferTransaction()
    .addTokenTransfer(usdc, AccountId.fromString(payer), -50_000)
    .addTokenTransfer(usdc, AccountId.fromString("0.0.9000"), 50_000)
    .setTransactionId(TransactionId.withValidStart(AccountId.fromString(payer), Timestamp.fromDate(new Date(validUntil - 120_000))))
    .setTransactionValidDuration(120)
    .setNodeAccountIds([AccountId.fromString("0.0.3")])
    .freeze();
  return Buffer.from((await tx.sign(PrivateKey.generateECDSA())).toBytes()).toString("base64");
}

/** A sealed `/run` paid per call in x402 (`transaction`: the payer's transfer, else the mock's own). */
async function runPerCall(machine: Machine, body: unknown, options: { transaction?: string; payer?: string } = {}) {
  const sealed = await sealInnerRequest(machine.keys.hpke.publicKey, { path: "/run", body });
  const post = (headers: Record<string, string> = {}) => machine.app.request("/sealed/v1", { method: "POST", body: sealed.message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream", ...headers } });
  const required = await post();
  expect(required.status).toBe(402);
  const paid = await post({ "payment-signature": payFor(required, { ...(options.payer ? { payer: options.payer } : {}), ...(options.transaction ? { transaction: options.transaction } : {}) }).header });
  // an outer 402: the kit found the payment already at its window's end (a very slow runner), no work
  if (paid.status === 402 && options.transaction !== undefined) return { v: 1 as const, status: 402, headers: {}, body: { error: { message: "outer 402: /v1/credits or a new payment" } }, receipt: null };
  expect(paid.status).toBe(200);
  return sealed.openResponse(new Uint8Array(await paid.arrayBuffer()));
}

describe("G1: a per-call payment whose window cannot cover the skill's worst case", () => {
  it("a transfer signed with an old valid start starts no work (before: the worker ran for nothing and held the machine's worker)", async () => {
    const t = await countingMachine();
    // the payer's transfer ends 17 s from now: 2 s of work before the kit's settlement margin
    const stale = await transferValidUntil(Date.now() + SETTLEMENT_MARGIN_MS + 2_000);
    const cut = await runPerCall(t.machine, runBody("slow"), { transaction: stale });
    expect(cut.status).toBeGreaterThanOrEqual(400);
    expect(cut.receipt).toBeNull();
    expect(t.facilitator.settled).toHaveLength(0);
    // an honest call right after, from another payer: it waits for the worker if the worker is held
    const honest = await runPerCall(t.machine, runBody("hello"), { payer: "0.0.8002" });
    expect(honest.status).toBe(200);
    // Before the fix: 2 runs. The stale payment's call was cut at 2 s (504), but its worker ran
    // its whole 4 s (the gate does not stop a running worker), for a call nobody paid and that
    // counted nothing against its payer, who could send the next one at once.
    expect(await t.runs()).toBe(1);
    expect(cut.status).toBe(402);
    expect(JSON.stringify(cut.body)).toContain("/v1/credits");
    // not counted against the payer either: it was refused before any work
    expect(t.machine.unpaidCount({ accountId: "0.0.8001", evmAddress: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" })).toBe(0);
  });

  it("a skill whose worst case passes the shortest window (as video-cut) takes no call paid per call, even a fresh one; a credit pays it", async () => {
    // worst case 100 s + 10 s of grace + 2 s = 112 s, more than the 97 s a fresh transfer leaves
    const t = await countingMachine({ worker: { timeoutMs: 100_000, mode: "run" }, requestTimeoutMs: 120_000 });
    const fresh = await transferValidUntil(Date.now() + 112_000);
    const perCall = await runPerCall(t.machine, runBody("hello"), { transaction: fresh });
    // Before the fix: 200 for a short input, and any long one started work the window then cut.
    expect(perCall.status).toBe(402);
    expect(perCall.receipt).toBeNull();
    expect(t.facilitator.settled).toHaveLength(0);
    expect(await t.runs()).toBe(0);

    // the client's way: one prepaid credit, bought with a transfer of the same age, then the call
    const ask = (headers: Record<string, string> = {}) => t.machine.app.request("/v1/credits", { method: "POST", body: "{}", headers: { "content-type": "application/json", ...headers } });
    const bought = await ask({ "payment-signature": payFor(await ask(), { transaction: await transferValidUntil(Date.now() + 112_000) }).header });
    expect(bought.status).toBe(200);
    const { token } = (await bought.json()) as SkillCreditPurchase;
    const body = runBody("hello");
    const proof = await PAYER.signMessage({ message: skillCreditProofMessage(decodeSkillCreditToken(token)!.id, body) });
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body, headers: { "x-credit-token": token, "x-credit-proof": proof } });
    const response = await t.machine.app.request("/sealed/v1", { method: "POST", body: sealed.message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream" } });
    const inner = await sealed.openResponse(new Uint8Array(await response.arrayBuffer()));
    expect(inner.status).toBe(200);
    expect(inner.receipt).not.toBeNull();
    expect(await t.runs()).toBe(1);
  });

  it("held: a fresh per-call payment on a skill that fits the window is served as before", async () => {
    const t = await countingMachine();
    const fresh = await transferValidUntil(Date.now() + 112_000);
    const inner = await runPerCall(t.machine, runBody("hello"), { transaction: fresh });
    expect(inner.status).toBe(200);
    expect(inner.receipt).not.toBeNull();
    expect(t.facilitator.settled).toHaveLength(1);
  });
});
