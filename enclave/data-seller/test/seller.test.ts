import { responseHashOf, sealInnerRequest, verifyDocument, type Machine } from "@am/enclave-kit";
import { payFor, readPaymentRequired } from "@am/enclave-kit/testing";
import { decodeHcsMessage, LedgerLineMessageSchema, receiptHash, verifyReceipt, type LedgerLine } from "@am/sdk";
import { encodePaymentSignatureHeader, decodePaymentSignatureHeader } from "@x402/core/http";
import { describe, expect, it } from "vitest";
import { clearRequestHash, decodeReceiptHeader, NOTICE, RECEIPT_HEADER, type SnapshotDocument } from "../src/seller.ts";
import { mockGateway, sellerMachine, summaryBuyer, testnetState } from "./helpers.ts";

const FACTUAL = "On Hedera testnet the oracles put HBAR near 0.0502 USD while the SaucerSwap V2 pool prices it about 46.8 times higher.";

async function ledgerLines(t: { machine: Machine; hedera: { messages: Map<string, Uint8Array[]> } }): Promise<LedgerLine[]> {
  await t.machine.ledger.flush();
  return t.hedera.messages.get(t.machine.state.ledgerTopic!)!.map((m) => {
    const decoded = decodeHcsMessage(LedgerLineMessageSchema, m);
    if (!decoded.ok) throw new Error(decoded.reason);
    return decoded.message.line;
  });
}

async function buy(machine: Machine, method: "GET" | "POST" = "GET") {
  const required = await machine.app.request("/v1/snapshot", { method });
  expect(required.status).toBe(402);
  const { header } = payFor(required);
  return { required, paid: await machine.app.request("/v1/snapshot", { method, headers: { "payment-signature": header } }), header };
}

describe("GET /v1/snapshot, paid in x402", () => {
  it("answers 402 with 0.02 USDC to the machine's own account, Circle USDC on Hedera testnet, and the bazaar extension", async () => {
    const t = await sellerMachine();
    const required = await t.machine.app.request("/v1/snapshot");
    expect(required.status).toBe(402);
    const header = readPaymentRequired(required);
    expect(header.accepts[0]).toMatchObject({ scheme: "exact", network: "hedera:testnet", asset: "0.0.429274", amount: "20000", payTo: t.machine.payTo });
    expect(header.resource).toMatchObject({ url: "https://machine.example/v1/snapshot" });
    const bazaar = header.extensions?.["bazaar"] as { info: { input: unknown; output: unknown }; schema: object };
    expect(bazaar.schema).toBeTypeOf("object");
    expect(bazaar.info.output).toBeTruthy();
    expect(t.chain.calls).toHaveLength(0); // nothing is read before a payment
  });

  it("serves a paid call: signed facts that verify, a receipt that verifies, one revenue line naming the payer", async () => {
    const g = await mockGateway(FACTUAL);
    const t = await sellerMachine({ buyer: summaryBuyer(g).buyer });
    const { paid } = await buy(t.machine);
    expect(paid.status).toBe(200);
    expect(paid.headers.get("payment-response")).toBeTruthy();
    const doc = (await paid.json()) as SnapshotDocument;

    // the answer: signed by the machine's in-memory key (EIP-191 over the sdk canonical JSON)
    expect(await verifyDocument(doc, t.machine.keys.address)).toEqual({ ok: true, signer: t.machine.keys.address });
    expect(doc).toMatchObject({
      v: 1,
      type: "hedera-defi-snapshot",
      network: "hedera-testnet",
      chainId: 296,
      seller: { address: t.machine.keys.address, account: t.machine.payTo, role: "data-seller", agentId: "212" },
      notice: NOTICE,
      summary: { text: FACTUAL, source: "ai" },
    });
    expect(doc.facts.poolVsMarket.ratio).toBe("46.81");
    // a changed fact breaks the signature
    expect((await verifyDocument({ ...doc, facts: { ...doc.facts, poolVsMarket: { ...doc.facts.poolVsMarket, ratio: "1.00" } } }, t.machine.keys.address)).ok).toBe(false);

    // the receipt (header), for the call in the clear
    const signed = decodeReceiptHeader(paid.headers.get(RECEIPT_HEADER)!);
    expect((await verifyReceipt(signed, { expectedSigner: t.machine.keys.address })).ok).toBe(true);
    expect(signed.receipt).toMatchObject({ role: "data-seller", skillVersion: "", payer: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4", amount: "20000", requestHash: clearRequestHash("GET"), responseHash: responseHashOf(doc) });

    // the books: the operator's HBAR, the AI summary (a cost), the sale (a revenue, the payer named for I12)
    const lines = await ledgerLines(t);
    expect(lines.map((l) => l.kind)).toEqual(["hbar-fee", "usdc-cost", "revenue"]);
    expect(lines[1]).toMatchObject({ kind: "usdc-cost", amount: "15000", counterparty: g.account });
    expect(lines[2]).toMatchObject({ kind: "revenue", amount: "20000", asset: "USDC", counterparty: "0.0.8001", txId: signed.receipt.payment, receiptHash: receiptHash(signed.receipt) });
    expect(t.seller.sales).toBe(1);
  });

  it("writes one revenue line per call and one cost line per AI purchase (the summary is reused within its window)", async () => {
    const g = await mockGateway(FACTUAL);
    const t = await sellerMachine({ buyer: summaryBuyer(g).buyer });
    for (let i = 0; i < 3; i++) expect((await buy(t.machine, i === 1 ? "POST" : "GET")).paid.status).toBe(200);
    const lines = await ledgerLines(t);
    expect(lines.filter((l) => l.kind === "revenue")).toHaveLength(3);
    expect(lines.filter((l) => l.kind === "usdc-cost")).toHaveLength(1);
    expect(g.calls).toHaveLength(1);
    expect(t.facilitator.settled).toHaveLength(3);
  });

  it("never serves one payment twice (the kit's replay guard)", async () => {
    const t = await sellerMachine();
    const { paid, header } = await buy(t.machine);
    expect(paid.status).toBe(200);
    const again = await t.machine.app.request("/v1/snapshot", { headers: { "payment-signature": header } });
    expect(again.status).toBe(402);
    expect(readPaymentRequired(again).error).toMatch(/already used/);
    expect(t.facilitator.settled).toHaveLength(1);
    expect((await ledgerLines(t)).filter((l) => l.kind === "revenue")).toHaveLength(1);
  });

  it("cannot be paid less than its price: a payment for a lower amount is refused, nothing is read nor settled", async () => {
    const t = await sellerMachine();
    const required = await t.machine.app.request("/v1/snapshot");
    const { header } = payFor(required);
    const payload = decodePaymentSignatureHeader(header);
    const cheaper = encodePaymentSignatureHeader({ ...payload, accepted: { ...payload.accepted, amount: "1" } });
    const refused = await t.machine.app.request("/v1/snapshot", { headers: { "payment-signature": cheaper } });
    expect(refused.status).toBe(402);
    expect(readPaymentRequired(refused).accepts[0]!.amount).toBe("20000");
    expect(t.facilitator.settled).toHaveLength(0);
    expect(t.chain.calls).toHaveLength(0);
  });

  it("reports a missing oracle as missing in a paid answer, and charges nothing when no fact at all can be read", async () => {
    const c = (await import("./helpers.ts")).clock();
    const state = testnetState(c.t);
    state.chainlink = "revert";
    const t = await sellerMachine({ chain: state, now: c });
    const { paid } = await buy(t.machine);
    const doc = (await paid.json()) as SnapshotDocument;
    expect(doc.facts.chainlinkHbarUsd).toMatchObject({ status: "missing", usd: null });
    expect(doc.summary).toMatchObject({ source: "numbers", fallbackReason: "no AI gateway is configured" });
    expect(doc.summary.text).toMatch(/Chainlink price missing/);

    state.supra = "revert";
    state.v1 = "revert";
    state.v2 = "revert";
    const { paid: empty } = await buy(t.machine);
    expect(empty.status).toBe(503);
    expect(await empty.json()).toEqual({ error: { message: "no fact could be read on Hedera right now; nothing was charged" } });
    expect(t.facilitator.settled).toHaveLength(1);
    expect((await ledgerLines(t)).filter((l) => l.kind === "revenue")).toHaveLength(1);
  });

  it("sells nothing before its admission", async () => {
    const t = await sellerMachine();
    t.admission.admitted = false;
    await t.machine.admission.refresh();
    const response = await t.machine.app.request("/v1/snapshot");
    expect(response.status).toBe(503);
  });
});

describe("the sealed route /v1/snapshot", () => {
  it("serves the same signed snapshot sealed, with the kit's receipt and revenue line", async () => {
    const t = await sellerMachine();
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/v1/snapshot", body: {}, method: "POST" });
    const post = (headers: Record<string, string> = {}) =>
      t.machine.app.request("/sealed/v1", { method: "POST", body: sealed.message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream", ...headers } });
    const required = await post();
    expect(required.status).toBe(402);
    expect(readPaymentRequired(required).accepts[0]!.amount).toBe("20000");
    const { header } = payFor(required);
    const paid = await post({ "payment-signature": header });
    expect(paid.status).toBe(200);
    const inner = await sealed.openResponse(new Uint8Array(await paid.arrayBuffer()));
    expect(inner.status).toBe(200);
    const doc = inner.body as SnapshotDocument;
    expect((await verifyDocument(doc, t.machine.keys.address)).ok).toBe(true);
    expect(inner.receipt).toMatchObject({ receipt: { role: "data-seller", amount: "20000", responseHash: responseHashOf(doc) } });
    const lines = await ledgerLines(t);
    expect(lines.filter((l) => l.kind === "revenue")).toHaveLength(1);
    // the sale is counted by the post-settlement hook, which the kit never awaits: wait for it
    while (t.seller.sales < 1) await new Promise((resolve) => setTimeout(resolve, 2));
    expect(t.seller.sales).toBe(1);
  });
});

describe("GET /v1/snapshot/status", () => {
  it("is free and says the price, whether it sells, the sales and the AI summaries bought", async () => {
    const t = await sellerMachine();
    await buy(t.machine);
    const status = (await (await t.machine.app.request("/v1/snapshot/status")).json()) as Record<string, unknown>;
    expect(status).toMatchObject({ v: 1, role: "data-seller", sales: 1, aiSummariesBought: 0, price: "0.02", selling: true, stoppedReason: null, armed: true });
  });
});

describe("buyers at the same moment share one snapshot in flight", () => {
  /** `n` payers the kit's payer directory knows (0.0.9000 …), each with its own EVM address. */
  function morePayers(t: { payers: { evmAddressOf(id: string): Promise<string | null>; accountIdOf(evm: string): Promise<string | null> } }, n: number) {
    const ids = Array.from({ length: n }, (_, i) => ({ id: `0.0.${9000 + i}`, evm: `0x${(0x9000 + i).toString(16).padStart(40, "0")}` }));
    const known = { evmAddressOf: t.payers.evmAddressOf.bind(t.payers), accountIdOf: t.payers.accountIdOf.bind(t.payers) };
    Object.assign(t.payers, {
      evmAddressOf: async (id: string) => ids.find((p) => p.id === id)?.evm ?? known.evmAddressOf(id),
      accountIdOf: async (evm: string) => ids.find((p) => p.evm === evm.toLowerCase())?.id ?? known.accountIdOf(evm),
    });
    return ids;
  }
  /** Lets every pending mock step (all resolved in microtasks or timers of 0 ms) run. */
  const settleTicks = async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  };

  it("50 buyers paying at once make 4 relay reads, not 200; each pays, gets its own receipt and revenue line; an unpaid or bad payment meanwhile gets nothing", async () => {
    const t = await sellerMachine({ readTimeoutMs: 5_000 });
    const payers = morePayers(t, 50);
    const release = t.chain.hold();
    // 49 buyers in the clear and one sealed, each with its own 402 (which reads nothing)
    const required = await Promise.all(payers.slice(0, 49).map(() => t.machine.app.request("/v1/snapshot")));
    expect(required.map((r) => r.status)).toEqual(Array(49).fill(402));
    const sealedMessage = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/v1/snapshot", body: {}, method: "POST" });
    const postSealed = (headers: Record<string, string> = {}) =>
      t.machine.app.request("/sealed/v1", { method: "POST", body: sealedMessage.message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream", ...headers } });
    const sealedRequired = await postSealed();
    expect(sealedRequired.status).toBe(402);
    expect(t.chain.calls).toHaveLength(0);
    // then all 50 pay at once, each its own payment
    const paidClear = Promise.all(required.map((r, i) => t.machine.app.request("/v1/snapshot", { headers: { "payment-signature": payFor(r, { payer: payers[i]!.id }).header } })));
    const paidSealed = postSealed({ "payment-signature": payFor(sealedRequired, { payer: payers[49]!.id }).header });
    while (t.facilitator.verified.length < 50) await new Promise((resolve) => setTimeout(resolve, 1));
    await settleTicks();
    // every paid call is waiting on the same snapshot: its 4 reads, once
    expect(t.chain.calls.slice(4)).toEqual([]);
    expect(t.chain.calls).toHaveLength(4);

    // meanwhile, a call with no payment and one with a bad payment get a 402, never the snapshot
    const unpaid = await t.machine.app.request("/v1/snapshot");
    expect(unpaid.status).toBe(402);
    const bad = await t.machine.app.request("/v1/snapshot", { headers: { "payment-signature": payFor(unpaid, { payer: payers[0]!.id, valid: false }).header } });
    expect(bad.status).toBe(402);
    expect(t.chain.calls).toHaveLength(4);

    release();
    const answers = await paidClear;
    const sealedAnswer = await paidSealed;
    expect(answers.map((r) => r.status)).toEqual(Array(49).fill(200));
    expect(sealedAnswer.status).toBe(200);
    const docs = (await Promise.all(answers.map((r) => r.json()))) as SnapshotDocument[];
    const sealedDoc = (await sealedMessage.openResponse(new Uint8Array(await sealedAnswer.arrayBuffer()))).body as SnapshotDocument;
    // one snapshot, signed once, served to each paying buyer
    expect(new Set([...docs, sealedDoc].map((d) => d.signature)).size).toBe(1);
    expect((await verifyDocument(sealedDoc, t.machine.keys.address)).ok).toBe(true);
    // each sale its own payment, receipt and revenue line
    const receipts = answers.map((r) => decodeReceiptHeader(r.headers.get(RECEIPT_HEADER)!).receipt);
    expect(new Set(receipts.map((r) => r.payment)).size).toBe(49);
    expect(new Set(receipts.map((r) => r.payer)).size).toBe(49);
    expect(receipts.every((r) => r.responseHash === responseHashOf(docs[0]!))).toBe(true);
    const revenue = (await ledgerLines(t)).filter((l) => l.kind === "revenue");
    expect(revenue).toHaveLength(50);
    expect(new Set(revenue.map((l) => l.counterparty)).size).toBe(50);
    expect(t.facilitator.settled).toHaveLength(50);

    // nothing is kept once served: the next buyer reads the chain again
    const later = await buy(t.machine);
    expect(later.paid.status).toBe(200);
    expect(t.chain.calls).toHaveLength(8);
  });
});
