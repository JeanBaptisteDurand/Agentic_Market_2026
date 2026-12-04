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
