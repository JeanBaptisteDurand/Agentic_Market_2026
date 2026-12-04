/**
 * The kit races a route against its call's deadline (security review 2, goal 6, "What remains": "the
 * kit does not race a route against its deadline"). A route that ignored its abort signal and
 * answered `200` after the cut was settled late (Hedera then refuses the transfer, and an honest
 * payer is counted as leaving work unpaid), or held the call open as long as it liked. Now:
 *
 * - at the deadline the route's signal aborts and the route has `ROUTE_ABORT_GRACE_MS` to answer for
 *   itself; then the kit answers `504` (nothing charged) and drops the route's late result;
 * - an answer under 400 that comes after the deadline is never settled: no receipt, no revenue line;
 * - a route that answers its own error within the grace keeps it, `billed` included (the gateway's cut
 *   upstream call, first round HP3).
 *
 * On the code before the fix: the late `200` was settled (one settlement, a receipt, a revenue line),
 * and the kit waited for the route as long as it took.
 */
import { AccountId, PrivateKey, Timestamp, TokenId, TransactionId, TransferTransaction } from "@hiero-ledger/sdk";
import { decodeHcsMessage, LedgerLineMessageSchema } from "@am/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { ROUTE_ABORT_GRACE_MS, SETTLEMENT_MARGIN_MS, type Machine, type SealedRoute } from "../src/machine.ts";
import { sealInnerRequest } from "../src/sealed.ts";
import { createTestMachine, payFor, type TestMachine } from "../src/testing.ts";
import type { Price } from "../src/x402.ts";

const machines: Machine[] = [];
afterEach(() => {
  for (const m of machines.splice(0)) m.stop();
});

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);
const PAYER = { accountId: "0.0.8001", evmAddress: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" as const };
/** How long after the start the call's deadline falls (the payment's window, less the settlement margin). */
const DEADLINE_MS = 300;

const PRICE: Price = {
  amount: 50_000n,
  resource: "https://machine.example/sealed/v1",
  description: "one run",
  discovery: { input: { v: 1, method: "POST", path: "/run", body: {} }, inputSchema: { type: "object" } },
};

async function signedTransfer(validStartMs: number): Promise<string> {
  const usdc = TokenId.fromString("0.0.429274");
  const tx = new TransferTransaction()
    .addTokenTransfer(usdc, AccountId.fromString("0.0.8001"), -50_000)
    .addTokenTransfer(usdc, AccountId.fromString("0.0.9000"), 50_000)
    .setTransactionId(TransactionId.withValidStart(AccountId.fromString("0.0.7000"), Timestamp.fromDate(new Date(validStartMs))))
    .setTransactionValidDuration(120)
    .setNodeAccountIds([AccountId.fromString("0.0.3")])
    .freeze();
  return Buffer.from((await tx.sign(PrivateKey.generateECDSA())).toBytes()).toString("base64");
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A machine (its clock stands still at NOW) with one paid route; the call's deadline is DEADLINE_MS of real time away. */
async function machineWith(route: SealedRoute): Promise<TestMachine> {
  const t = await createTestMachine({ role: "skill:video-cut", config: { skillVersion: "1.0.0", requestTimeoutMs: 60_000 }, now: () => NOW });
  machines.push(t.machine);
  t.machine.sealedRoute("/run", route);
  await t.boot();
  return t;
}

async function paidCall(t: TestMachine) {
  const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { n: 1 } });
  const post = (headers: Record<string, string> = {}) =>
    t.machine.app.request("/sealed/v1", { method: "POST", body: sealed.message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream", ...headers } });
  const required = await post();
  expect(required.status).toBe(402);
  // a transfer whose window ends DEADLINE_MS after the settlement margin: the kit cuts the work then
  const { header } = payFor(required, { transaction: await signedTransfer(NOW + SETTLEMENT_MARGIN_MS + DEADLINE_MS - 120_000) });
  const started = Date.now();
  const response = await post({ "payment-signature": header });
  const elapsed = Date.now() - started;
  expect(response.status).toBe(200);
  const inner = await sealed.openResponse(new Uint8Array(await response.arrayBuffer()));
  return { inner, elapsed };
}

async function revenueLines(t: TestMachine): Promise<number> {
  await t.machine.ledger.flush();
  const messages = t.hedera.messages.get(t.machine.state.ledgerTopic!) ?? [];
  return messages.map((m) => decodeHcsMessage(LedgerLineMessageSchema, m)).filter((l) => l.ok && l.message.line.kind === "revenue").length;
}

describe("a route raced against its call's deadline", () => {
  it("a route that ignores its signal and answers 200 just after the deadline (within the grace): 504, nothing settled, no receipt, no revenue line; its work counts against the payer and the route hears it was not charged", async () => {
    let aborted = false;
    const unsettled: string[] = [];
    const t = await machineWith({
      price: () => PRICE,
      async handle(_request, { signal }) {
        signal.addEventListener("abort", () => (aborted = true));
        await sleep(DEADLINE_MS + 400);
        return { status: 200, body: { done: true } };
      },
      unsettled(_request, reason) {
        unsettled.push(reason);
      },
    });
    const { inner } = await paidCall(t);
    expect(aborted).toBe(true);
    expect(inner.status).toBe(504);
    expect(JSON.stringify(inner.body)).toMatch(/payment expired/);
    expect(inner.receipt).toBeNull();
    expect(t.facilitator.settled).toHaveLength(0);
    expect(await revenueLines(t)).toBe(0);
    // the work was done (the gateway's provider paid): a billed error, as a cut upstream call (remains 2)
    expect(t.machine.billedErrorCount(PAYER)).toBe(1);
    // an answer under 400 that was not charged: the route gives back what it counted on that payment
    expect(unsettled).toEqual(["too-late"]);
  });

  it("a route that never stops: the kit answers 504 at the deadline plus the grace, and the late result, when it comes, is dropped", async () => {
    let finished = false;
    const t = await machineWith({
      price: () => PRICE,
      async handle() {
        await sleep(DEADLINE_MS + ROUTE_ABORT_GRACE_MS + 2_500);
        finished = true;
        return { status: 200, body: { done: true } };
      },
    });
    const { inner, elapsed } = await paidCall(t);
    expect(inner.status).toBe(504);
    expect(finished).toBe(false);
    // at the deadline plus the grace, not when the route ends (a slow runner gets a second of slack)
    expect(elapsed).toBeLessThan(DEADLINE_MS + ROUTE_ABORT_GRACE_MS + 1_500);
    while (!finished) await sleep(50);
    await sleep(50);
    expect(t.facilitator.settled).toHaveLength(0);
    expect(await revenueLines(t)).toBe(0);
  }, 20_000);

  it("held: a route that answers its own billed error within the grace keeps it (counted against the payer), and an answer before the deadline is charged", async () => {
    const billed = await machineWith({
      price: () => PRICE,
      handle: (_request, { signal }) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => setTimeout(() => resolve({ status: 504, billed: true, body: { error: { message: "the provider timed out" } } }), 200));
        }),
    });
    const cut = await paidCall(billed);
    expect(cut.inner.status).toBe(504);
    expect(JSON.stringify(cut.inner.body)).toMatch(/provider timed out/);
    expect(billed.machine.billedErrorCount(PAYER)).toBe(1);
    expect(billed.facilitator.settled).toHaveLength(0);

    const quick = await machineWith({ price: () => PRICE, handle: async () => ({ status: 200, body: { done: true } }) });
    const served = await paidCall(quick);
    expect(served.inner.status).toBe(200);
    expect(served.inner.receipt).not.toBeNull();
    expect(quick.facilitator.settled).toHaveLength(1);
    expect(await revenueLines(quick)).toBe(1);
  });
});
