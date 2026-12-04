/**
 * Goal 5's open items, on the indexer (docs/security-review.md, goal 5, "What remains"):
 * - remains 4: revenue is counted only when the mirror node shows its settlement crediting the
 *   machine with the price (a dishonest facilitator's settlement is flagged, never counted);
 * - remains 5: the faucet's USDC moved on to other accounts still counts as funded by us there.
 */
import { describe, expect, it } from "vitest";
import { followFaucetMoney } from "../src/faucetFollow.ts";
import { LedgerResponseSchema, RevenueResponseSchema } from "../src/schemas.ts";
import { start } from "./helpers.ts";
import { ID, NOW, ts } from "./world.ts";

const USDC = "0.0.429274";
const EXTERNAL_TX = `${ID.external}-1796410000-000000000`;

const revenueLine = (payer: string, amount: string, txId: string, at: number) => ({
  v: 1,
  type: "ledger-line",
  line: { kind: "revenue", amount, asset: "USDC", counterparty: payer, txId, receiptHash: `0x${"ab".repeat(32)}`, at },
});

async function linesOf(s: Awaited<ReturnType<typeof start>>, payer: string) {
  return LedgerResponseSchema.parse((await s.get("/api/ledger?kind=revenue&limit=500")).json).lines.filter((l) => l.counterparty === payer);
}

describe("remains 4: a settlement the mirror node does not show is never revenue", () => {
  it("counts every honestly settled line, and says so on each row", async () => {
    const s = await start();
    const revenue = RevenueResponseSchema.parse((await s.get("/api/revenue")).json);
    expect(revenue.totals).toEqual({ external: "0.10", fundedByUs: "0.35", ours: "0.08", total: "0.53" });
    const rows = LedgerResponseSchema.parse((await s.get("/api/ledger?kind=revenue&limit=500")).json).lines;
    expect(rows.every((r) => r.settlement?.status === "verified")).toBe(true);
  });

  it("a settlement that credited another account: flagged on its row, out of every total", async () => {
    const s = await start({ prepare: (w) => w.mirror.setSettlement(EXTERNAL_TX, { credits: [{ account: "0.0.9999999", amount: 50_000n }] }) });
    const [row] = await linesOf(s, ID.external);
    expect(row!.settlement).toEqual({ status: "refused", reason: "the settlement did not credit the machine's account" });
    expect(row!.payerClass).toBeNull();
    expect(row!.split).toBeNull();
    // Before the fix: the facilitator's word was enough, external 0.10 and total 0.53.
    const revenue = RevenueResponseSchema.parse((await s.get("/api/revenue")).json);
    expect(revenue.totals).toEqual({ external: "0.05", fundedByUs: "0.35", ours: "0.08", total: "0.48" });
    const health = (await s.get("/api/health")).json as { issues?: string[] } | null;
    expect(JSON.stringify(health)).toMatch(/settlement audit: 1 revenue line not counted/);
  });

  it("refuses a failed settlement, one that credited less than the lines claim, and one the mirror node never shows", async () => {
    for (const [prepare, reason] of [
      [(w: Awaited<ReturnType<typeof start>>["world"]) => w.mirror.setSettlement(EXTERNAL_TX, { result: "INSUFFICIENT_TOKEN_BALANCE", credits: [{ account: ID.videoCut, amount: 50_000n }] }), "the settlement transaction failed"],
      [(w: Awaited<ReturnType<typeof start>>["world"]) => w.mirror.setSettlement(EXTERNAL_TX, { credits: [{ account: ID.videoCut, amount: 49_999n }] }), "the settlement credited the machine less than its lines claim"],
      [(w: Awaited<ReturnType<typeof start>>["world"]) => w.mirror.dropSettlement(EXTERNAL_TX), "the settlement is not on the mirror node"],
      [(w: Awaited<ReturnType<typeof start>>["world"]) => w.mirror.setSettlement(EXTERNAL_TX, { credits: [{ account: ID.videoCut, amount: 50_000n, tokenId: "0.0.5449" }] }), "the settlement did not credit the machine's account"],
    ] as const) {
      const s = await start({ prepare });
      const [row] = await linesOf(s, ID.external);
      expect(row!.settlement).toEqual({ status: "refused", reason });
      expect(RevenueResponseSchema.parse((await s.get("/api/revenue")).json).totals.external).toBe("0.05");
    }
  });

  it("a fresh line waits for its settlement (pending, not counted), then counts once the mirror node shows it", async () => {
    const txId = `${ID.external}-${NOW - 10}-000000001`;
    const s = await start({
      prepare: (w) => {
        w.mirror.addMessage(ID.videoCutLedger, revenueLine(ID.external, "50000", txId, NOW - 10), ts(NOW - 9), ID.videoCut);
        w.mirror.dropSettlement(txId);
      },
    });
    const pending = (await linesOf(s, ID.external)).find((l) => l.txId === txId)!;
    expect(pending.settlement).toEqual({ status: "pending", reason: "the settlement is not on the mirror node yet" });
    expect(RevenueResponseSchema.parse((await s.get("/api/revenue")).json).totals.external).toBe("0.10");
    s.world.mirror.setSettlement(txId, { debits: [{ account: ID.external, amount: 50_000n }], credits: [{ account: ID.videoCut, amount: 50_000n }] });
    await s.indexer.refresh();
    expect((await linesOf(s, ID.external)).find((l) => l.txId === txId)!.settlement).toEqual({ status: "verified", reason: null });
    expect(RevenueResponseSchema.parse((await s.get("/api/revenue")).json).totals.external).toBe("0.15");
  });

  it("a pack's calls are checked together, in order: the lines past what the purchase credited are refused, the honest ones before them stay counted", async () => {
    const txId = `${ID.external}-1796430000-000000000`;
    const s = await start({
      prepare: (w) => {
        // three calls served from one pack of 0.15 (three lines of 0.05 with its purchase), then a fourth line
        for (let i = 0; i < 4; i++) w.mirror.addMessage(ID.gatewayLedger, revenueLine(ID.external, "50000", txId, 1796430010 + i), ts(1796430020 + i), ID.gateway);
        w.mirror.setSettlement(txId, { debits: [{ account: ID.external, amount: 150_000n }], credits: [{ account: ID.gateway, amount: 150_000n }] });
      },
    });
    const rows = (await linesOf(s, ID.external)).filter((l) => l.txId === txId).sort((a, b) => a.sequence - b.sequence);
    expect(rows.map((r) => r.settlement?.status)).toEqual(["verified", "verified", "verified", "refused"]);
    expect(rows[3]!.settlement?.reason).toBe("the settlement credited the machine less than its lines claim");
  });

  it("a fake line naming a pack another payer bought, with units left, is refused, and the pack's honest lines stay counted", async () => {
    const pack = `${ID.external}-1796430000-000000000`;
    const s = await start({
      prepare: (w) => {
        // ID.external bought a pack of 0.15 and spent one call; a lying facilitator names that purchase for a call of ID.served
        w.mirror.addMessage(ID.gatewayLedger, revenueLine(ID.external, "50000", pack, 1796430010), ts(1796430020), ID.gateway);
        w.mirror.addMessage(ID.gatewayLedger, revenueLine(ID.served, "50000", pack, 1796430011), ts(1796430021), ID.gateway);
        w.mirror.addMessage(ID.gatewayLedger, revenueLine(ID.external, "50000", pack, 1796430012), ts(1796430022), ID.gateway);
        w.mirror.addMessage(ID.gatewayLedger, revenueLine(ID.external, "50000", pack, 1796430013), ts(1796430023), ID.gateway);
        w.mirror.setSettlement(pack, { debits: [{ account: ID.external, amount: 150_000n }], credits: [{ account: ID.gateway, amount: 150_000n }] });
      },
    });
    // Before the fix: the fake line was verified (the pack credited the machine enough), and once
    // the pack's last call came, every line of it, the honest ones included, flipped to refused.
    const [fake] = (await linesOf(s, ID.served)).filter((l) => l.txId === pack);
    expect(fake!.settlement).toEqual({ status: "refused", reason: "the settlement was not paid by the line's payer" });
    const honest = (await linesOf(s, ID.external)).filter((l) => l.txId === pack);
    expect(honest.map((r) => r.settlement?.status)).toEqual(["verified", "verified", "verified"]);
  });
});

describe("remains 5: the faucet's USDC moved on still counts as funded by us", () => {
  const SECOND = "0.0.8000020";
  const THIRD = "0.0.8000021";
  const STRANGER = "0.0.8000030";

  it("a served address sends its grant to a second account, which pays our agent: funded by us, not external", async () => {
    const tx2 = `${SECOND}-1796430500-000000000`;
    const s = await start({
      prepare: (w) => {
        // ID.served got 0.50 from the faucet; it moves 0.40 to a second account, which pays video-cut 0.05
        w.mirror.addTokenTransfer(USDC, ID.served, SECOND, 400_000n, ts(1796400500, 7));
        w.mirror.addMessage(ID.videoCutLedger, revenueLine(SECOND, "50000", tx2, 1796430500), ts(1796430510), ID.videoCut);
      },
    });
    const [row] = await linesOf(s, SECOND);
    // Before the fix: "external", and external 0.15
    expect(row!.payerClass).toBe("funded-by-us");
    expect(RevenueResponseSchema.parse((await s.get("/api/revenue")).json).totals).toMatchObject({ external: "0.10", fundedByUs: "0.40" });
  });

  it("follows the money hop after hop, never past what was granted, and never taints money that is not the faucet's", async () => {
    const s = await start({
      prepare: (w) => {
        // served (0.50 granted) → second 0.90 (only 0.50 of it can be ours) → third 0.30
        w.mirror.addTokenTransfer(USDC, ID.served, SECOND, 900_000n, ts(1796400500, 7));
        w.mirror.addTokenTransfer(USDC, SECOND, THIRD, 300_000n, ts(1796400600, 7));
        // an outside account's own money to a stranger: not the faucet's
        w.mirror.addTokenTransfer(USDC, ID.external, STRANGER, 300_000n, ts(1796400700, 7));
        w.mirror.addMessage(ID.videoCutLedger, revenueLine(THIRD, "200000", `${THIRD}-1796430600-000000000`, 1796430600), ts(1796430610), ID.videoCut);
        w.mirror.addMessage(ID.videoCutLedger, revenueLine(SECOND, "600000", `${SECOND}-1796430700-000000000`, 1796430700), ts(1796430710), ID.videoCut);
        w.mirror.addMessage(ID.videoCutLedger, revenueLine(STRANGER, "50000", `${STRANGER}-1796430800-000000000`, 1796430800), ts(1796430810), ID.videoCut);
      },
    });
    expect((await linesOf(s, THIRD)).map((l) => l.payerClass)).toEqual(["funded-by-us"]);
    // the second account got 0.50 of the faucet's money: its 0.60 payment is 0.50 ours, 0.10 external
    const [second] = await linesOf(s, SECOND);
    expect(second!.payerClass).toBe("mixed");
    expect(second!.split).toEqual({ external: "0.10", fundedByUs: "0.50", ours: "0.00" });
    expect((await linesOf(s, STRANGER)).map((l) => l.payerClass)).toEqual(["external"]);
  });

  it("the rule itself: bounded by what each account holds tainted, transfers to our accounts not followed, hops bounded", () => {
    const transfers = new Map([
      ["A", [{ consensusTimestamp: "1.000000000", transactionId: "x", to: "B", amount: 70n }, { consensusTimestamp: "2.000000000", transactionId: "y", to: "OURS", amount: 10n }, { consensusTimestamp: "3.000000000", transactionId: "z", to: "C", amount: 70n }]],
      ["B", [{ consensusTimestamp: "4.000000000", transactionId: "w", to: "D", amount: 100n }]],
      ["D", [{ consensusTimestamp: "5.000000000", transactionId: "v", to: "E", amount: 100n }]],
    ]);
    const { moved, follow } = followFaucetMoney({
      grants: new Map([["A", { amount: 100n, from: null }]]),
      transfersOf: (a) => transfers.get(a),
      excluded: (a) => a === "OURS",
      maxHops: 2,
    });
    expect(Object.fromEntries(moved)).toEqual({ B: 70n, C: 30n, D: 70n });
    expect(follow.map((f) => [f.account, f.depth])).toEqual([["A", 0], ["B", 1], ["C", 1], ["D", 2]]);
  });
});
