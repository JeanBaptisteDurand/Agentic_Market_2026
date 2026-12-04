/**
 * The settlement audit (HP5) reaches every figure the site shows: a revenue line the audit refused,
 * or has not read yet, is listed with its `settlement` but never counted, in the revenue totals
 * (hardpay.test.ts), in a skill's receipts (`receipts.count`, `receipts.revenue`, which the store,
 * the home page and the skill page print), nor in a sealed agent's `sales`.
 */
import { describe, expect, it } from "vitest";
import { TemplatesResponseSchema } from "@am/sdk";
import { LedgerResponseSchema, SkillDetailSchema, SkillsResponseSchema } from "../src/schemas.ts";
import { start } from "./helpers.ts";
import { ID, NOW, ts } from "./world.ts";

const EXTERNAL_TX = `${ID.external}-1796410000-000000000`;

type Started = Awaited<ReturnType<typeof start>>;

async function figures(s: Started) {
  const detail = SkillDetailSchema.parse((await s.get("/api/skills/video-cut")).json);
  const listed = SkillsResponseSchema.parse((await s.get("/api/skills")).json).skills.find((x) => x.id === "video-cut")!;
  const ledger = LedgerResponseSchema.parse((await s.get("/api/ledger?kind=revenue&limit=500")).json);
  const agent = ledger.agents.find((a) => a.ledgerTopic === ID.videoCutLedger)!;
  return { detail, listed, agent, rows: detail.recentReceipts };
}

describe("a refused or pending revenue line is never counted in a skill's receipts or an agent's sales", () => {
  it("refused: listed with its reason, out of the receipts' count and sum and of the sales", async () => {
    const honest = await figures(await start());
    expect(honest.rows.every((r) => r.settlement?.status === "verified")).toBe(true);
    const s = await start({ prepare: (w) => w.mirror.setSettlement(EXTERNAL_TX, { credits: [{ account: "0.0.9999999", amount: 50_000n }] }) });
    const after = await figures(s);
    const refused = after.rows.find((r) => r.txId === EXTERNAL_TX)!;
    expect(refused.settlement).toEqual({ status: "refused", reason: "the settlement did not credit the machine's account" });
    // still listed, never counted (before the fix: the same count and sum as the honest world)
    expect(after.rows).toHaveLength(honest.rows.length);
    expect(after.detail.receipts.count).toBe(honest.detail.receipts.count - 1);
    expect(Number(after.detail.receipts.revenue)).toBeCloseTo(Number(honest.detail.receipts.revenue) - 0.05, 6);
    expect(after.listed.receipts).toEqual(after.detail.receipts);
    expect(after.agent.sales).toBe(honest.agent.sales - 1);
  });

  it("pending: listed as not read yet, out of the counts until the mirror node shows it, then counted", async () => {
    const txId = `${ID.external}-${NOW - 10}-000000001`;
    const honest = await figures(await start());
    const s = await start({
      prepare: (w) => {
        w.mirror.addMessage(ID.videoCutLedger, { v: 1, type: "ledger-line", line: { kind: "revenue", amount: "50000", asset: "USDC", counterparty: ID.external, txId, receiptHash: `0x${"ab".repeat(32)}`, at: NOW - 10 } }, ts(NOW - 9), ID.videoCut);
        w.mirror.dropSettlement(txId);
      },
    });
    const pending = await figures(s);
    expect(pending.rows.find((r) => r.txId === txId)!.settlement?.status).toBe("pending");
    expect(pending.detail.receipts).toEqual(honest.detail.receipts);
    expect(pending.agent.sales).toBe(honest.agent.sales);
    s.world.mirror.setSettlement(txId, { debits: [{ account: ID.external, amount: 50_000n }], credits: [{ account: ID.videoCut, amount: 50_000n }] });
    await s.indexer.refresh();
    const counted = await figures(s);
    expect(counted.detail.receipts.count).toBe(honest.detail.receipts.count + 1);
    expect(counted.agent.sales).toBe(honest.agent.sales + 1);
  });
});

describe("a refused or pending gateway line never sets a template's observed price", () => {
  it("Smart DCA+ keeps the price its agent last paid in a counted line", async () => {
    const refusedTx = `${ID.agent}-${NOW - 20}-000000002`;
    const pendingTx = `${ID.agent}-${NOW - 10}-000000003`;
    const line = (amount: string, txId: string, at: number) => ({ v: 1, type: "ledger-line", line: { kind: "revenue", amount, asset: "USDC", counterparty: ID.agent, txId, receiptHash: `0x${"cd".repeat(32)}`, at } });
    const s = await start({
      prepare: (w) => {
        w.mirror.addMessage(ID.gatewayLedger, line("990000", refusedTx, NOW - 20), ts(NOW - 19), ID.gateway);
        w.mirror.setSettlement(refusedTx, { credits: [{ account: "0.0.9999999", amount: 990_000n }] });
        w.mirror.addMessage(ID.gatewayLedger, line("880000", pendingTx, NOW - 10), ts(NOW - 9), ID.gateway);
        w.mirror.dropSettlement(pendingTx);
      },
    });
    const templates = TemplatesResponseSchema.parse((await s.get("/api/templates")).json).templates;
    // before the fix: 0.88, the newest line, which the mirror node does not show yet
    expect(templates.find((t) => t.id === "smart-dca-plus")!.pricePerAction).toBe("0.015");
  });
});
