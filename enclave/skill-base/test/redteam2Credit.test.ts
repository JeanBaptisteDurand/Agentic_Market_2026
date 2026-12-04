/**
 * Red team, second round, goal 1 (docs/security-review-2.md): the prepaid skill credit of PR 70
 * (`POST /v1/credits` on a skill gate, src/credit.ts, the kit's prepaid path), attacked as a whole.
 *
 * The attacks that held stay here as regression tests (another machine, a tampered token, a proof
 * moved to another body, two spends at once over HTTP, a credit past its day, a caller gone after
 * the work, the same receipt, revenue line and split as one x402 call). The two that worked:
 * - C1: the cap counted spent credits and had no share per payer, so one payer could stop a
 *   machine selling credits to anyone for a day (and `skill_run` has no other way to pay a long
 *   call);
 * - C2: a purchase whose caller had gone before the settlement was still settled: paid, and the
 *   token went nowhere.
 */
import { setTimeout as delay } from "node:timers/promises";
import { sealInnerRequest, type Machine } from "@am/enclave-kit";
import { payFor } from "@am/enclave-kit/testing";
import { canonicalJsonBytes } from "@am/sdk";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { decodeSkillCreditToken, SKILL_CREDITS_PER_PAYER, SkillCreditBook, skillCreditProofMessage, type SkillCreditPurchase } from "../src/credit.ts";
import { callRun, createSkillTestMachine, echoSkill, fakeReads, fileEntry, ledgerLines, workerScript } from "./helpers.ts";

const node = process.execPath;

// Remix's public test accounts, the payers the mock directory knows (0.0.8001, 0.0.8002): not secrets.
const PAYER = privateKeyToAccount("0x503f38a9c967ed597e47fe25643985f032b072db8075426a92110f82df48dfcb");
const OTHER = privateKeyToAccount("0x7e5bfb82febc4c2c8529167104271ceec190eafdca277314912eaabdb67c6e5f");

const ECHO = `
import { readFileSync, writeFileSync } from "node:fs";
const [inDir, outDir] = process.argv.slice(2);
const job = JSON.parse(readFileSync(inDir + "/job.json", "utf8"));
const text = readFileSync(inDir + "/" + job.docs[0], "utf8");
if (text.startsWith("slow")) await new Promise((r) => setTimeout(r, 600));
if (text.endsWith("crash")) process.exit(1);
writeFileSync(outDir + "/copy.txt", text);
`;

async function echoMachine(options: { now?: () => number } = {}) {
  const skill = echoSkill();
  const script = await workerScript(ECHO);
  return createSkillTestMachine({ skill, commands: ({ inDir, outDir }) => ({ run: [node, script, inDir, outDir] }), reads: fakeReads({ manifestHash: skill.manifestHash }), ...options });
}

const runBody = (text: string) => ({ skill: "echo-skill", version: "1.0.0", inputs: { docs: [fileEntry("notes.txt", "text/plain", text)], note: "n" } });

async function buyCredit(machine: Machine, options: { payer?: string; signal?: AbortSignal } = {}) {
  const ask = (headers: Record<string, string> = {}, signal?: AbortSignal) =>
    machine.app.request("/v1/credits", { method: "POST", body: "{}", headers: { "content-type": "application/json", ...headers }, ...(signal ? { signal } : {}) });
  const required = await ask();
  expect(required.status).toBe(402);
  return ask({ "payment-signature": payFor(required, options.payer ? { payer: options.payer } : {}).header }, options.signal);
}

async function tokenOf(machine: Machine, payer?: string): Promise<string> {
  const bought = await buyCredit(machine, payer ? { payer } : {});
  expect(bought.status).toBe(200);
  return ((await bought.json()) as SkillCreditPurchase).token;
}

/** A sealed `/run` carrying a credit token and a proof (signed by `signer` over `proofBody`, the sent body by default). */
async function runWithCredit(machine: Machine, body: unknown, token: string, options: { signer?: typeof PAYER; proofBody?: unknown; signal?: AbortSignal } = {}) {
  const id = decodeSkillCreditToken(token)?.id ?? "0".repeat(32);
  const proof = await (options.signer ?? PAYER).signMessage({ message: skillCreditProofMessage(id, options.proofBody ?? body) });
  const sealed = await sealInnerRequest(machine.keys.hpke.publicKey, { path: "/run", body, headers: { "x-credit-token": token, "x-credit-proof": proof } });
  const response = await machine.app.request("/sealed/v1", {
    method: "POST",
    body: sealed.message as Uint8Array<ArrayBuffer>,
    headers: { "content-type": "application/octet-stream" },
    ...(options.signal ? { signal: options.signal } : {}),
  });
  const inner = response.status === 200 ? await sealed.openResponse(new Uint8Array(await response.arrayBuffer())) : null;
  return { response, inner };
}

async function admitted(machine: Machine): Promise<void> {
  for (let i = 0; i < 400 && !machine.admitted; i++) await delay(5);
  expect(machine.admitted).toBe(true);
}

/** Re-signs nothing: swaps a field in the token's JSON and keeps the machine's signature. */
function tamper(token: string, change: Record<string, unknown>): string {
  const dot = token.lastIndexOf(".");
  const fields = { ...decodeSkillCreditToken(token)!, ...change };
  return `${Buffer.from(canonicalJsonBytes(fields)).toString("base64url")}${token.slice(dot)}`;
}

describe("red team 2, goal 1: attacks on the prepaid skill credit that held", () => {
  it("a credit of one machine is refused by another machine of the same skill, before any work", async () => {
    const a = await echoMachine();
    const b = await echoMachine();
    const token = await tokenOf(a.machine);
    const spent = await runWithCredit(b.machine, runBody("hello"), token);
    expect(spent.response.status).toBe(402);
    expect(spent.response.headers.get("x-credit-refused")).toMatch(/not signed by this machine/);
    expect(b.facilitator.settled).toHaveLength(0);
    expect(b.splitter.history).toHaveLength(0);
  });

  it("a token whose fields were changed (price, payer, skill, expiry, id) keeps no signature: refused", async () => {
    const t = await echoMachine();
    const token = await tokenOf(t.machine);
    const other = await tokenOf(t.machine);
    for (const change of [
      { price: "1" },
      { payer: OTHER.address.toLowerCase(), payerAccount: "0.0.8002" },
      { skill: "video-cut" },
      { expiresAt: 4_102_444_800 },
      { id: decodeSkillCreditToken(other)!.id },
    ]) {
      const forged = tamper(token, change);
      const signer = "payer" in change ? OTHER : PAYER;
      const { response } = await runWithCredit(t.machine, runBody("hello"), forged, { signer });
      expect(response.status).toBe(402);
      expect(response.headers.get("x-credit-refused")).toMatch(/not signed by this machine/);
    }
    expect(t.facilitator.settled).toHaveLength(2);
  });

  it("a payer's proof for one body does not pay for another body (a captured proof cannot be moved)", async () => {
    const t = await echoMachine();
    const token = await tokenOf(t.machine);
    const { response } = await runWithCredit(t.machine, runBody("something else"), token, { proofBody: runBody("hello") });
    expect(response.status).toBe(402);
    expect(response.headers.get("x-credit-refused")).toMatch(/another payer/);
    expect((await runWithCredit(t.machine, runBody("hello"), token)).inner!.status).toBe(200);
  });

  it("two sealed calls at once with one credit over HTTP: one is served and charged, the other refused before any work", async () => {
    const t = await echoMachine();
    const token = await tokenOf(t.machine);
    const [a, b] = await Promise.all([runWithCredit(t.machine, runBody("slow one"), token), runWithCredit(t.machine, runBody("slow two"), token)]);
    const served = [a, b].filter((r) => r.inner?.status === 200);
    const refused = [a, b].filter((r) => r.response.status === 402);
    expect(served).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(refused[0]!.response.headers.get("x-credit-refused")).toMatch(/being spent|spent/);
    await t.splitter.flush();
    expect(t.splitter.history).toHaveLength(1);
    expect(t.facilitator.settled).toHaveLength(1);
  });

  it("a credit does not outlive its day, nor is it given back usable past it after a call held it", async () => {
    let clock = Date.now();
    const t = await echoMachine({ now: () => clock });
    const token = await tokenOf(t.machine);
    const id = decodeSkillCreditToken(token)!.id;
    clock += 86_400_000 + 1_000;
    // a day later the machine renews its admission first (its own clock moved too)
    await admitted(t.machine);
    const late = await runWithCredit(t.machine, runBody("hello"), token);
    expect(late.response.status).toBe(402);
    expect(late.response.headers.get("x-credit-refused")).toMatch(/unknown or expired/);

    // held by a failing call across its end: given back, then refused as expired
    const second = await tokenOf(t.machine);
    const secondId = decodeSkillCreditToken(second)!.id;
    clock += 86_400_000 - 2_000;
    await admitted(t.machine);
    const crashing = runWithCredit(t.machine, runBody("slow crash"), second);
    for (let i = 0; i < 200 && t.gate.credits.stateOf(secondId) !== "held"; i++) await delay(5);
    expect(t.gate.credits.stateOf(secondId)).toBe("held");
    clock += 3_000;
    // still held past its end while its call runs (never dropped under a call)
    expect(t.gate.credits.stateOf(secondId)).toBe("held");
    expect((await crashing).inner!.status).toBeGreaterThanOrEqual(400);
    const after = await runWithCredit(t.machine, runBody("hello"), second);
    expect(after.response.status).toBe(402);
    expect(t.gate.credits.stateOf(secondId)).toBeNull();
    expect(t.gate.credits.stateOf(id)).toBeNull();
  });

  it("a caller who hangs up during the work gets no answer and keeps the credit: the work is not kept for it", async () => {
    const t = await echoMachine();
    const token = await tokenOf(t.machine);
    const id = decodeSkillCreditToken(token)!.id;
    const controller = new AbortController();
    const pending = runWithCredit(t.machine, runBody("slow work"), token, { signal: controller.signal }).catch(() => null);
    await delay(150);
    controller.abort();
    const result = await pending;
    expect(result?.inner ?? null).toBeNull();
    // wait for the machine to finish the work it was doing
    for (let i = 0; i < 100 && t.gate.credits.stateOf(id) === "held"; i++) await delay(20);
    expect(t.gate.credits.stateOf(id)).toBe("unused");
    await t.splitter.flush();
    expect(t.splitter.history).toHaveLength(0);
    await t.machine.ledger.flush();
    expect(ledgerLines(t.hedera).filter((l) => l.kind === "revenue")).toHaveLength(0);
  });

  it("the receipt, the revenue line and the split of a credit call are those of one x402 call (I12)", async () => {
    const t = await echoMachine();
    const perCall = await callRun(t.machine, runBody("hello"));
    expect(perCall.inner!.status).toBe(200);
    const token = await tokenOf(t.machine);
    const prepaid = await runWithCredit(t.machine, runBody("hello"), token);
    expect(prepaid.inner!.status).toBe(200);
    const [x, c] = [perCall.inner!.receipt!.receipt, prepaid.inner!.receipt!.receipt];
    expect({ payer: c.payer, amount: c.amount, role: c.role }).toEqual({ payer: x.payer, amount: x.amount, role: x.role });
    expect(c.payment).toBe(decodeSkillCreditToken(token)!.purchaseTx);
    await t.splitter.flush();
    expect(t.splitter.history).toHaveLength(2);
    const [sx, sc] = t.splitter.history;
    expect(sc!.total).toBe(sx!.total);
    expect(sc!.legs.map((l) => [l.role, l.account, l.amount])).toEqual(sx!.legs.map((l) => [l.role, l.account, l.amount]));
    expect(sc!.paymentTx).toBe(c.payment);
    await t.machine.ledger.flush();
    const revenue = ledgerLines(t.hedera).filter((l) => l.kind === "revenue");
    expect(revenue.map((l) => [l.amount, l.counterparty])).toEqual([
      [x.amount, "0.0.8001"],
      [c.amount, "0.0.8001"],
    ]);
    expect(revenue.map((l) => l.txId)).toEqual([x.payment, c.payment]);
  });
});

describe("red team 2, goal 1: C1, one payer could stop a machine selling credits to everyone", () => {
  it("spent credits do not count against the machine's cap (it holds unspent credits at most)", async () => {
    const book = new SkillCreditBook({ machine: PAYER.address, signer: PAYER, skill: "echo-skill", version: "1.0.0", maxHeld: 2 });
    const payer = { accountId: "0.0.8001", evmAddress: PAYER.address };
    for (let i = 1; i <= 2; i++) {
      const { token } = await book.issue({ payer, price: 1n, purchaseTx: `0.0.8001-1796900000-00000000${i}` });
      const proof = await PAYER.signMessage({ message: skillCreditProofMessage(decodeSkillCreditToken(token)!.id, { a: i }) });
      const used = await book.use(token, { body: { a: i }, proof });
      if (!("use" in used)) throw new Error(used.refused);
      used.use.commit();
    }
    // two calls served and paid: nothing unspent is held, the machine still sells
    expect(book.full).toBe(false);
    expect(book.refusal(OTHER.address)).toBeNull();
  });

  it("one payer holds a share of the unspent credits at most: past it, that payer is refused before paying, the others still buy", async () => {
    // a client keeps one or two unspent credits; 20 is the share (before the fix: 10 000 for one payer, spent ones included)
    const SHARE = 20;
    const t = await echoMachine();
    const tokens: string[] = [];
    for (let i = 0; i < SHARE; i++) tokens.push(await tokenOf(t.machine));
    const settled = t.facilitator.settled.length;
    const more = await buyCredit(t.machine);
    expect(more.status).toBe(503);
    expect(((await more.json()) as { error: string }).error).toMatch(/nothing was charged/);
    expect(t.facilitator.settled).toHaveLength(settled);
    // another payer is still sold one
    expect((await buyCredit(t.machine, { payer: "0.0.8002" })).status).toBe(200);
    // spending one frees the payer's share
    expect((await runWithCredit(t.machine, runBody("hello"), tokens[0]!)).inner!.status).toBe(200);
    expect((await buyCredit(t.machine)).status).toBe(200);
    expect(SKILL_CREDITS_PER_PAYER).toBe(SHARE);
  });
});

describe("red team 2, goal 1: C2, a purchase settled after its caller had gone", () => {
  it("a caller gone before the settlement is not charged (nothing settled, no credit issued)", async () => {
    const t = await echoMachine();
    const verify = t.facilitator.verify.bind(t.facilitator);
    const controller = new AbortController();
    let verifying!: () => void;
    const reached = new Promise<void>((resolve) => (verifying = resolve));
    t.facilitator.verify = async (payload, requirements) => {
      verifying();
      await delay(100);
      return verify(payload, requirements);
    };
    const pending = buyCredit(t.machine, { signal: controller.signal }).catch(() => null);
    await reached;
    controller.abort();
    await pending;
    await delay(150);
    expect(t.facilitator.settled).toHaveLength(0);
    expect(t.gate.credits.held).toBe(0);
  });
});
