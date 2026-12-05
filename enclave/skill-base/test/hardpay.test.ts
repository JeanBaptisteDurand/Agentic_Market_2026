/**
 * Goal 5's open items, on the skill machine (docs/security-review.md, goal 5):
 * - the payment window of a long call (polish5's request 1): a prepaid credit, bought in x402
 *   before the call, pays a call longer than one transfer's window; bound to its payer, one call
 *   per credit, held while it runs, given back on a failed call; the same receipt, revenue line
 *   and split as an x402 call;
 * - the conflict of two fixes (remains 6): once the plan's payment is signed and sent, the gate's
 *   plan budget only stops the gate waiting: the paid call goes on, the gateway serves and settles
 *   it, and never counts this machine as a payer that hung up.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { AccountId, PrivateKey, Timestamp, TokenId, TransactionId, TransferTransaction } from "@hiero-ledger/sdk";
import { SETTLEMENT_MARGIN_MS, sealInnerRequest, type Machine, type Price, type SealedRoute } from "@am/enclave-kit";
import { createTestMachine, payFor } from "@am/enclave-kit/testing";
import { verifyReceipt } from "@am/sdk";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { loadSkill } from "../src/config.ts";
import { decodeSkillCreditToken, SkillCreditBook, skillCreditProofMessage, type SkillCreditPurchase } from "../src/credit.ts";
import { DailySpend, PlanBuyer, PlanPurchaseError, type Purchase } from "../src/plan.ts";
import { countingScheme, PLAN_PAYER } from "./gateway.ts";
import { CREATOR, createSkillTestMachine, echoSkill, fakeReads, fileEntry, ledgerLines, workerScript } from "./helpers.ts";

const node = process.execPath;
const repo = path.resolve(import.meta.dirname, "../../..");

// Remix's public test accounts, the payers the mock directory knows (0.0.8001, 0.0.8002): not secrets.
const PAYER = privateKeyToAccount("0x503f38a9c967ed597e47fe25643985f032b072db8075426a92110f82df48dfcb");
const OTHER = privateKeyToAccount("0x7e5bfb82febc4c2c8529167104271ceec190eafdca277314912eaabdb67c6e5f");

/** The echo worker: /out/copy.txt = the doc; "crash" exits 1; "slow" works `SLOW_MS` first. */
const SLOW_MS = 2_000;
const ECHO = `
import { readFileSync, writeFileSync } from "node:fs";
const [inDir, outDir] = process.argv.slice(2);
const job = JSON.parse(readFileSync(inDir + "/job.json", "utf8"));
const text = readFileSync(inDir + "/" + job.docs[0], "utf8");
if (text === "crash") process.exit(1);
if (text === "slow") await new Promise((r) => setTimeout(r, ${SLOW_MS}));
writeFileSync(outDir + "/copy.txt", text);
`;

/** `now`: the clock of the gate and of the kit (their timers stay real). */
async function echoMachine(options: { now?: () => number } = {}) {
  const skill = echoSkill();
  const script = await workerScript(ECHO);
  return createSkillTestMachine({ skill, commands: ({ inDir, outDir }) => ({ run: [node, script, inDir, outDir] }), reads: fakeReads({ manifestHash: skill.manifestHash }), ...options });
}

const runBody = (text: string) => ({ skill: "echo-skill", version: "1.0.0", inputs: { docs: [fileEntry("notes.txt", "text/plain", text)], note: "n" } });

/** A payer's signed USDC transfer valid until `validUntil` (ms), as `@x402/hedera`'s client builds one. */
async function transferValidUntil(validUntil: number): Promise<string> {
  const usdc = TokenId.fromString("0.0.429274");
  const tx = new TransferTransaction()
    .addTokenTransfer(usdc, AccountId.fromString("0.0.8001"), -50_000)
    .addTokenTransfer(usdc, AccountId.fromString("0.0.9000"), 50_000)
    .setTransactionId(TransactionId.withValidStart(AccountId.fromString("0.0.8001"), Timestamp.fromDate(new Date(validUntil - 120_000))))
    .setTransactionValidDuration(120)
    .setNodeAccountIds([AccountId.fromString("0.0.3")])
    .freeze();
  return Buffer.from((await tx.sign(PrivateKey.generateECDSA())).toBytes()).toString("base64");
}

/** `POST /v1/credits`: the 402, then the payment (a short-lived transfer when `validUntil` is set). */
async function buyCredit(machine: Machine, options: { payer?: string; validUntil?: number } = {}) {
  const ask = (headers: Record<string, string> = {}) => machine.app.request("/v1/credits", { method: "POST", body: "{}", headers: { "content-type": "application/json", ...headers } });
  const required = await ask();
  expect(required.status).toBe(402);
  const transaction = options.validUntil === undefined ? undefined : await transferValidUntil(options.validUntil);
  const paid = await ask({ "payment-signature": payFor(required, { ...(options.payer ? { payer: options.payer } : {}), ...(transaction ? { transaction } : {}) }).header });
  return paid;
}

/** A sealed `/run` paid by a credit token, with the payer's proof (by `signer`, PAYER by default). */
async function runWithCredit(machine: Machine, body: unknown, token: string, options: { signer?: typeof PAYER | null } = {}) {
  const id = decodeSkillCreditToken(token)!.id;
  const signer = options.signer === undefined ? PAYER : options.signer;
  const proof: Record<string, string> = signer === null ? {} : { "x-credit-proof": await signer.signMessage({ message: skillCreditProofMessage(id, body) }) };
  const sealed = await sealInnerRequest(machine.keys.hpke.publicKey, { path: "/run", body, headers: { "x-credit-token": token, ...proof } });
  const response = await machine.app.request("/sealed/v1", { method: "POST", body: sealed.message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream" } });
  const inner = response.status === 200 ? await sealed.openResponse(new Uint8Array(await response.arrayBuffer())) : null;
  return { response, inner };
}

describe("a prepaid credit pays a skill call longer than one transfer's window", () => {
  it("bought in x402 at the registered price, spent by one /run: the same receipt, revenue line and split as an x402 call", async () => {
    const t = await echoMachine();
    const bought = await buyCredit(t.machine);
    expect(bought.status).toBe(200);
    const credit = (await bought.json()) as SkillCreditPurchase;
    expect(credit).toMatchObject({ requests: 1, skill: "echo-skill", version: "1.0.0", payer: PAYER.address.toLowerCase() });
    expect(t.facilitator.settled).toHaveLength(1);
    const purchaseTx = decodeSkillCreditToken(credit.token)!.purchaseTx;

    const { inner } = await runWithCredit(t.machine, runBody("hello"), credit.token);
    expect(inner!.status).toBe(200);
    expect((await verifyReceipt(inner!.receipt, { expectedSigner: t.keys.address })).ok).toBe(true);
    // the receipt names the purchase's transaction, as an x402 call's names its settlement
    expect(inner!.receipt!.receipt).toMatchObject({ payer: PAYER.address.toLowerCase(), amount: "50000", payment: purchaseTx });
    // no second settlement: the call spent what was paid
    expect(t.facilitator.settled).toHaveLength(1);
    await t.splitter.flush();
    expect(t.transfers.sent).toHaveLength(1);
    await t.machine.ledger.flush();
    const lines = ledgerLines(t.hedera).filter((l) => l.kind !== "hbar-fee").sort((a, b) => a.kind.localeCompare(b.kind));
    expect(lines.map((l) => [l.kind, l.amount, l.counterparty, l.txId])).toEqual([
      ["revenue", "50000", "0.0.8001", purchaseTx],
      ["usdc-cost", "50000", CREATOR.account, expect.any(String)],
    ]);
  });

  it("a payment whose window ends before the work could is refused before the work (402, not charged) when paid per call, served in full when paid by a credit bought with it", async () => {
    // a transfer with a short window: the work of SLOW_MS passes its end less the settlement margin.
    // The machines' clock is the test's and stands still (as the kit's paymentWindow test): signing,
    // sealing and a loaded runner no longer eat the window, so the machine's check before the work
    // always sees SLOW_MS / 2 left (on the wall clock, a loaded machine got the 402 "this payment
    // expires" instead, rehearsal4 and polish9); the work's limit is still a real timer of that
    // length, which the slow work (SLOW_MS) outlives.
    const NOW = Date.now();
    const clock = { now: () => NOW };
    const validUntil = () => NOW + SETTLEMENT_MARGIN_MS + SLOW_MS / 2;
    const perCall = await echoMachine(clock);
    const sealed = await sealInnerRequest(perCall.machine.keys.hpke.publicKey, { path: "/run", body: runBody("slow") });
    const post = (headers: Record<string, string> = {}) => perCall.machine.app.request("/sealed/v1", { method: "POST", body: sealed.message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream", ...headers } });
    const required = await post();
    const paid = await post({ "payment-signature": payFor(required, { transaction: await transferValidUntil(validUntil()) }).header });
    expect(paid.status, "the payment was accepted (its window had not passed yet)").toBe(200);
    const cut = await sealed.openResponse(new Uint8Array(await paid.arrayBuffer()));
    // before red team 2's G1: 504, cut by the kit while the worker ran on (test/redteam2Window.test.ts)
    expect(cut.status).toBe(402);
    expect(perCall.facilitator.settled).toHaveLength(0);

    const prepaid = await echoMachine(clock);
    const bought = await buyCredit(prepaid.machine, { validUntil: validUntil() });
    expect(bought.status).toBe(200);
    const { inner } = await runWithCredit(prepaid.machine, runBody("slow"), ((await bought.json()) as SkillCreditPurchase).token);
    expect(inner!.status).toBe(200);
    expect(inner!.receipt).not.toBeNull();
    expect(prepaid.facilitator.settled).toHaveLength(1);
    // real timers on purpose (the cut at SLOW_MS / 2, then the full SLOW_MS): about 3 s of wall time,
    // so its own limit rather than Vitest's 5 s, which a loaded runner passed (review of polish9).
  }, 20_000);

  it("is bound to its payer: no proof, or another key's proof, is refused before any work", async () => {
    const t = await echoMachine();
    const { token } = (await (await buyCredit(t.machine)).json()) as SkillCreditPurchase;
    for (const signer of [null, OTHER]) {
      const { response } = await runWithCredit(t.machine, runBody("hello"), token, { signer });
      expect(response.status).toBe(402);
      expect(response.headers.get("x-credit-refused")).toMatch(signer === null ? /proof required/ : /another payer/);
    }
    expect(t.splitter.history).toHaveLength(0);
    // the payer itself still can
    expect((await runWithCredit(t.machine, runBody("hello"), token)).inner!.status).toBe(200);
  });

  it("serves one call per credit: a failed call gives it back, a charged one spends it", async () => {
    const t = await echoMachine();
    const { token } = (await (await buyCredit(t.machine)).json()) as SkillCreditPurchase;
    const id = decodeSkillCreditToken(token)!.id;
    const crashed = await runWithCredit(t.machine, runBody("crash"), token);
    expect(crashed.inner!.status).toBeGreaterThanOrEqual(400);
    expect(t.gate.credits.stateOf(id)).toBe("unused");
    expect((await runWithCredit(t.machine, runBody("hello"), token)).inner!.status).toBe(200);
    expect(t.gate.credits.stateOf(id)).toBe("used");
    const again = await runWithCredit(t.machine, runBody("hello again"), token);
    expect(again.response.status).toBe(402);
    expect(again.response.headers.get("x-credit-refused")).toMatch(/spent/);
    expect(t.facilitator.settled).toHaveLength(1);
  });

  it("two calls at once cannot both spend one credit", async () => {
    const book = new SkillCreditBook({ machine: PLAN_PAYER.address, signer: PAYER, skill: "echo-skill", version: "1.0.0" });
    // the book's own key signs its tokens: use the payer's key as the machine's in this unit test
    const credit = await book.issue({ payer: { accountId: "0.0.8001", evmAddress: PAYER.address }, price: 50_000n, purchaseTx: "0.0.8001-1796900000-000000001" });
    const proof = await PAYER.signMessage({ message: skillCreditProofMessage(decodeSkillCreditToken(credit.token)!.id, { a: 1 }) });
    const [a, b] = await Promise.all([book.use(credit.token, { body: { a: 1 }, proof }), book.use(credit.token, { body: { a: 1 }, proof })]);
    expect([a, b].filter((r) => "use" in r)).toHaveLength(1);
    expect([a, b].filter((r) => "refused" in r).map((r) => (r as { refused: string }).refused)).toEqual(["this credit is being spent by another call"]);
  });

  it("sells nothing (no 402, no payment) for another skill, nor past the credits a machine may hold", async () => {
    const t = await echoMachine();
    const wrong = await t.machine.app.request("/v1/credits", { method: "POST", body: JSON.stringify({ skill: "video-cut" }), headers: { "content-type": "application/json" } });
    expect(wrong.status).toBe(400);
    const full = new SkillCreditBook({ machine: PLAN_PAYER.address, signer: PAYER, skill: "echo-skill", version: "1.0.0", maxHeld: 1 });
    expect(full.full).toBe(false);
    await full.issue({ payer: { accountId: "0.0.8001", evmAddress: PAYER.address }, price: 1n, purchaseTx: "0.0.8001-1796900000-000000002" });
    expect(full.full).toBe(true);
  });
});

/** The inference gateway, offline, whose provider answers only when the test says so. */
async function heldGateway() {
  const t = await createTestMachine({ role: "inference" });
  let release!: () => void;
  const answered = new Promise<void>((resolve) => (release = resolve));
  let reached!: () => void;
  const reachedProvider = new Promise<void>((resolve) => (reached = resolve));
  const price: Price = { amount: 15_000n, resource: "https://machine.example/sealed/v1", description: "one call", discovery: { input: {}, inputSchema: { type: "object" } } };
  const route: SealedRoute = {
    price: () => price,
    async handle() {
      reached();
      await answered;
      return { status: 200, body: { object: "chat.completion", choices: [{ message: { role: "assistant", content: JSON.stringify({ segments: [{ clip: "clips-1.mp4", from: 0, to: 5 }] }) } }] } };
    },
  };
  t.machine.sealedRoute("/v1/chat/completions", route);
  await t.boot();
  // as a real HTTP client: the buyer's abort reaches the gateway as its caller gone
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => t.machine.app.request(new URL(String(url)).pathname, init)) as typeof globalThis.fetch;
  return { t, fetch, release, reachedProvider, account: t.machine.state.account!, address: t.machine.keys.address, hpke: t.machine.keys.hpkePublicKey };
}

describe("remains 6: the gate's plan budget never aborts a paid plan already sent", () => {
  it("the exact sequence: signed, sent, the budget runs out while the provider answers; the call still settles, the gateway counts nothing unpaid", async () => {
    const g = await heldGateway();
    const scheme = countingScheme();
    const reads = fakeReads({ gatewayAddress: g.address, gatewayAccount: g.account, gatewayHpke: g.hpke });
    const lines: unknown[] = [];
    const buyer = new PlanBuyer({ gatewayUrl: "https://gateway.example", reads, scheme: () => scheme, machineAddress: PLAN_PAYER.address, price: 15_000n, daily: new DailySpend(1_000_000n), log: { info() {}, warn() {}, error() {}, addSecret() {} }, fetch: g.fetch });
    const budget = new AbortController();
    const buying = buyer.buy({ messages: [{ role: "user", content: "plan" }] }, budget.signal).catch((e: unknown) => e);
    await g.reachedProvider;
    // the gate's plan budget (or the skill's own limit) ends here, the provider still working
    budget.abort();
    const error = await buying;
    expect(error).toBeInstanceOf(PlanPurchaseError);
    expect(error).toMatchObject({ code: "timed-out", nothingSigned: false, unconfirmed: 15_000n });
    // the provider answers afterwards: the paid call was not cut
    g.release();
    const late = await (error as PlanPurchaseError).settling!;
    expect(late).not.toBeNull();
    lines.push((late as Purchase).line);
    expect(g.t.facilitator.settled).toHaveLength(1);
    // Before the fix: the paid request was aborted with the budget, the gateway saw its caller gone,
    // settled nothing and counted this machine (which buys for every user of the skill) as unpaid.
    expect(g.t.machine.unpaidCount({ accountId: PLAN_PAYER.account, evmAddress: PLAN_PAYER.address })).toBe(0);
    expect(lines).toHaveLength(1);
  });

  it("in a video-cut run: the fallback plan renders at the budget, and the plan's cost line arrives once the gateway settles it", async () => {
    const skill = loadSkill(JSON.parse(readFileSync(path.join(repo, "skills/video-cut/machine/gate.json"), "utf8")), new Uint8Array(readFileSync(path.join(repo, "skills/video-cut/manifest.json"))));
    const g = await heldGateway();
    const scheme = countingScheme();
    const reads = fakeReads({ manifestHash: skill.manifestHash, gatewayAddress: g.address, gatewayAccount: g.account, gatewayHpke: g.hpke });
    const script = await workerScript(`
import { readFileSync, writeFileSync } from "node:fs";
const [mode, inDir, outDir] = process.argv.slice(2);
const job = JSON.parse(readFileSync(inDir + "/job.json", "utf8"));
if (mode === "analyze") {
  const clips = job.clips.map((name) => ({ name, durationSeconds: 12, width: 640, height: 360, fps: 30, hasAudio: false, scenes: [0, 4], loudnessDb: [] }));
  writeFileSync(outDir + "/analysis.json", JSON.stringify({ skill: "video-cut", kind: "analysis", schema: 1, ok: true, clips }));
} else {
  writeFileSync(outDir + "/promo.mp4", "FAKE-MP4:" + JSON.stringify(job.plan));
  writeFileSync(outDir + "/report.json", JSON.stringify({ ok: true }));
}
`);
    const t = await createSkillTestMachine({
      skill,
      commands: ({ inDir, outDir }) => ({ analyze: [node, script, "analyze", inDir, outDir], render: [node, script, "render", inDir, outDir] }),
      reads,
      planBudgetMs: 300,
      planBuyer: (_machine, r, log) => new PlanBuyer({ gatewayUrl: "https://gateway.example", reads: r, scheme: () => scheme, machineAddress: PLAN_PAYER.address, price: 15_000n, daily: new DailySpend(1_000_000n), log, fetch: g.fetch }),
    });
    const { token } = (await (await buyCredit(t.machine)).json()) as SkillCreditPurchase;
    const { inner } = await runWithCredit(t.machine, { skill: "video-cut", version: "1.0.1", inputs: { clips: [fileEntry("a.mp4", "video/mp4", "x")], seconds: "10" } }, token);
    expect(inner!.status).toBe(200);
    expect(scheme.signed).toHaveLength(1);
    // the gateway answers after the run: the purchase settles, its cost line is written
    g.release();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await t.machine.ledger.flush();
    expect(g.t.facilitator.settled).toHaveLength(1);
    expect(g.t.machine.unpaidCount({ accountId: PLAN_PAYER.account, evmAddress: PLAN_PAYER.address })).toBe(0);
    const costs = ledgerLines(t.hedera).filter((l) => l.kind === "usdc-cost" && l.counterparty === g.account);
    expect(costs.map((l) => l.amount)).toEqual(["15000"]);
  });
});

