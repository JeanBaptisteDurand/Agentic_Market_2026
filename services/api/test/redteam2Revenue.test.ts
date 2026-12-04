/**
 * Red team 2, goal 3: the settlement audit and the faucet taint (PR 70, PR 72). Each test is an
 * attack on the code as it was: it failed before the fix written next to it
 * (docs/security-review-2.md, "Goal 3").
 */
import { describe, expect, it } from "vitest";
import { MirrorNodeError } from "@am/sdk";
import type { Mirror } from "../src/chain.ts";
import { OutgoingTransfers } from "../src/chain.ts";
import { followFaucetMoney } from "../src/faucetFollow.ts";
import { SETTLEMENT_GRACE_SECONDS, SettlementAudit } from "../src/settlementAudit.ts";
import { LedgerResponseSchema, RevenueResponseSchema } from "../src/schemas.ts";
import { start } from "./helpers.ts";
import { ID, ts } from "./world.ts";

const USDC = "0.0.429274";

const revenueLine = (payer: string, amount: string, txId: string, at: number) => ({
  v: 1,
  type: "ledger-line",
  line: { kind: "revenue", amount, asset: "USDC", counterparty: payer, txId, receiptHash: `0x${"cd".repeat(32)}`, at },
});

async function linesOf(s: Awaited<ReturnType<typeof start>>, payer: string) {
  return LedgerResponseSchema.parse((await s.get("/api/ledger?kind=revenue&limit=500")).json).lines.filter((l) => l.counterparty === payer);
}

const t = (s: number) => `${s}.000000000`;
const move = (at: number, to: string, amount: bigint, tx = `tx${at}`) => ({ consensusTimestamp: t(at), transactionId: tx, to, amount });

describe("red team 2, goal 3: the faucet's taint", () => {
  it("T1: taint that reaches an account after it was walked still moves on with its later transfers", () => {
    // A got 10 from the faucet: 1 to C, 9 to B, B passes its 9 to C, then C sends all 10 to D.
    const transfers = new Map([
      ["A", [move(1, "C", 1n), move(2, "B", 9n)]],
      ["B", [move(3, "C", 9n)]],
      ["C", [move(4, "D", 10n)]],
    ]);
    const { moved } = followFaucetMoney({ grants: new Map([["A", { amount: 10n, from: null }]]), transfersOf: (a) => transfers.get(a), excluded: () => false });
    // Before the fix: the walk moved C's taint once (1, when C was reached), so D held 1 of the
    // faucet's 10 and its payments of the other 9 counted as external.
    expect(moved.get("D")).toBe(10n);
  });

  it("T2: an account reached first through a later transfer is followed from its first tainted receipt", () => {
    // Grants A then B (in that order); B tainted C at 1, A at 5.
    const transfers = new Map([
      ["A", [move(5, "C", 3n)]],
      ["B", [move(1, "C", 3n)]],
    ]);
    const { follow } = followFaucetMoney({
      grants: new Map([
        ["A", { amount: 3n, from: null }],
        ["B", { amount: 3n, from: null }],
      ]),
      transfersOf: (a) => transfers.get(a),
      excluded: () => false,
    });
    // Before the fix: C was read from 5, so what it moved on between 1 and 5 was never seen.
    expect(follow.find((f) => f.account === "C")?.from).toBe(t(1));
  });

  it("T3: dust sent to many accounts cannot push a real move out of the followed accounts", () => {
    // The attacker (grant X) sends 1 base unit to 8 accounts first; an honest served address H moves
    // its grant to its agent G, which pays from a second account P.
    const dust = Array.from({ length: 8 }, (_, i) => move(1 + i, `dust${i}`, 1n));
    const transfers = new Map<string, ReturnType<typeof move>[]>([
      ["X", dust],
      ["H", [move(20, "G", 400n)]],
      ["G", [move(21, "P", 400n)]],
    ]);
    const { moved, follow } = followFaucetMoney({
      grants: new Map([
        ["X", { amount: 500n, from: null }],
        ["H", { amount: 400n, from: null }],
      ]),
      transfersOf: (a) => transfers.get(a),
      excluded: () => false,
      maxAccounts: 6,
    });
    // Before the fix: the first four dust accounts took the last places, G was never read, and P's
    // 400 of faucet money counted as external.
    expect(follow.map((f) => f.account)).toContain("G");
    expect(moved.get("P")).toBe(400n);
  });

  it("T4: an account's two moves in one transaction (a contract's two child records) are both read", async () => {
    const id = "0.0.8000050-1796400000-000000000";
    const record = (nonce: number, ts: string, to: string) => ({
      consensus_timestamp: ts,
      transaction_id: id,
      nonce,
      name: "CRYPTOTRANSFER",
      result: "SUCCESS",
      token_transfers: [
        { token_id: USDC, account: "0.0.8000050", amount: -100 },
        { token_id: USDC, account: to, amount: 100 },
      ],
    });
    const mirror = {
      async getJson() {
        return { transactions: [record(1, "1796400001.000000001", "0.0.8000051"), record(2, "1796400001.000000002", "0.0.8000052")], links: { next: null } };
      },
    } as unknown as Mirror;
    const stream = new OutgoingTransfers("0.0.8000050", USDC);
    await stream.poll(mirror, null);
    // Before the fix: the records were told apart by transaction id, so the second move was dropped
    // and its 100 of taint left the follow.
    expect(stream.transfers.map((x) => x.to)).toEqual(["0.0.8000051", "0.0.8000052"]);
  });

  it("T5: faucet money paid to a skill machine and split to its outside creator stays funded by us when the creator pays our agents", async () => {
    const CREATOR = "0.0.8000040";
    const s = await start({
      prepare: (w) => {
        // ID.served (0.50 from the faucet) pays video-cut 0.05; the machine pays an outside creator 0.0425
        w.mirror.addTokenTransfer(USDC, ID.served, ID.videoCut, 50_000n, ts(1796410095, 7));
        w.mirror.addTokenTransfer(USDC, ID.videoCut, CREATOR, 42_500n, ts(1796410120, 7));
        w.mirror.addMessage(ID.gatewayLedger, revenueLine(CREATOR, "40000", `${CREATOR}-1796430900-000000000`, 1796430900), ts(1796430910), ID.gateway);
      },
    });
    // Before the fix: transfers to our machines were not followed, so the faucet's money came back
    // from the creator's account as external revenue.
    expect((await linesOf(s, CREATOR)).map((l) => l.payerClass)).toEqual(["funded-by-us"]);
  });

  it("T6: an account first tainted by a grant read late is read again from that earlier receipt", async () => {
    const C = "0.0.8000060";
    const D = "0.0.8000061";
    const s = await start({
      prepare: (w) => {
        // servedSmall (0.10) → C at 1796400200; C → D 0.10 at 1796400500; served (0.50) → C at 1796400900
        w.mirror.addTokenTransfer(USDC, ID.servedSmall, C, 100_000n, ts(1796400200, 7));
        w.mirror.addTokenTransfer(USDC, C, D, 100_000n, ts(1796400500, 7));
        w.mirror.addTokenTransfer(USDC, ID.served, C, 100_000n, ts(1796400900, 7));
        w.mirror.addMessage(ID.gatewayLedger, revenueLine(D, "100000", `${D}-1796430900-000000000`, 1796430900), ts(1796430910), ID.gateway);
        // servedSmall's transfers cannot be read on the first refresh
        w.mirror.failWhen = (path) => path.includes(`account.id=${ID.servedSmall}`);
      },
    });
    s.world.mirror.failWhen = null;
    s.setNow(1_796_500_000 + 3_600);
    await s.indexer.refresh();
    // Before the fix: C was read from 1796400900 (where served's transfer found it) and never again
    // from earlier, so its move to D was never seen and D's payment counted as external.
    expect((await linesOf(s, D)).map((l) => l.payerClass)).toEqual(["funded-by-us"]);
  });

  it("review: what an account passes to our machines is at most the taint it received, over many payments", () => {
    // A got 1 from the faucet, pays machine M 1 a hundred times (99 of them with its own clean
    // money), then M pays its outside creator C 85; A also moves its 1 to D.
    const transfers = new Map([
      ["A", [...Array.from({ length: 100 }, (_, i) => move(1 + i, "M", 1_000_000n)), move(200, "D", 1_000_000n)]],
      ["M", [move(300, "C", 85_000_000n)]],
    ]);
    const { moved } = followFaucetMoney({
      grants: new Map([["A", { amount: 1_000_000n, from: null }]]),
      transfersOf: (a) => transfers.get(a),
      excluded: (a) => a === "M",
      passThrough: (a) => a === "M",
    });
    // Before the fix: each payment passed A's whole taint on, so M held 100 and C 85 from a grant of 1.
    expect(moved.get("M")).toBe(1_000_000n);
    expect(moved.get("C")).toBe(1_000_000n);
    // the payer's own taint is not reduced by paying our machine (counted twice, never external)
    expect(moved.get("D")).toBe(1_000_000n);
  });

  it("review: an account read again from an earlier receipt keeps the taint it already passed on while the gap is read", async () => {
    const C = "0.0.8000062";
    const D = "0.0.8000063";
    const E = "0.0.8000064";
    const s = await start({
      prepare: (w) => {
        // servedSmall (0.10) → C at 200; C → D 0.10 at 500; served (0.10) → C at 900; C → E 0.10 at 950
        w.mirror.addTokenTransfer(USDC, ID.servedSmall, C, 100_000n, ts(1796400200, 7));
        w.mirror.addTokenTransfer(USDC, C, D, 100_000n, ts(1796400500, 7));
        w.mirror.addTokenTransfer(USDC, ID.served, C, 100_000n, ts(1796400900, 7));
        w.mirror.addTokenTransfer(USDC, C, E, 100_000n, ts(1796400950, 7));
        w.mirror.addMessage(ID.gatewayLedger, revenueLine(D, "100000", `${D}-1796430900-000000000`, 1796430900), ts(1796430910), ID.gateway);
        w.mirror.addMessage(ID.gatewayLedger, revenueLine(E, "100000", `${E}-1796430950-000000000`, 1796430950), ts(1796430960), ID.gateway);
        // servedSmall's transfers cannot be read on the first refresh: C is read from 900 only
        w.mirror.failWhen = (path) => path.includes(`account.id=${ID.servedSmall}`);
      },
    });
    expect((await linesOf(s, E)).map((l) => l.payerClass)).toEqual(["funded-by-us"]);
    // The next refresh finds C tainted from 200, but C's re-read fails.
    s.world.mirror.failWhen = (path) => path.includes(`account.id=${C}`);
    s.setNow(1_796_500_000 + 3_600);
    await s.indexer.refresh();
    // Before the fix: C's stream was replaced by an empty one, so E's payment turned external.
    expect((await linesOf(s, E)).map((l) => l.payerClass)).toEqual(["funded-by-us"]);
    // Once the gap is read, C's earlier move to D counts too.
    s.world.mirror.failWhen = null;
    s.setNow(1_796_500_000 + 3_700);
    await s.indexer.refresh();
    expect((await linesOf(s, D)).map((l) => l.payerClass)).toEqual(["funded-by-us"]);
    expect((await linesOf(s, E)).map((l) => l.payerClass)).toEqual(["funded-by-us"]);
  });

  it("review: a bounded re-read stops at its bound and joins the stream's transfers", async () => {
    const A = "0.0.8000070";
    const at = (n: number) => `17964000${String(n).padStart(2, "0")}.000000000`;
    const record = (n: number, to: string) => ({
      consensus_timestamp: at(n),
      transaction_id: `${A}-${n}`,
      name: "CRYPTOTRANSFER",
      result: "SUCCESS",
      token_transfers: [
        { token_id: USDC, account: A, amount: -100 },
        { token_id: USDC, account: to, amount: 100 },
      ],
    });
    // a mirror whose next link drops the upper bound (it must not matter)
    const all = [record(1, "0.0.8000071"), record(2, "0.0.8000072"), record(3, "0.0.8000073")];
    const mirror = {
      async getJson(path: string) {
        const gte = /timestamp=gte:([0-9.]+)/.exec(path)?.[1];
        const gt = /timestamp=gt:([0-9.]+)/.exec(path)?.[1];
        const rows = all.filter((r) => (gte === undefined || r.consensus_timestamp >= gte) && (gt === undefined || r.consensus_timestamp > gt));
        return { transactions: rows.slice(0, 1), links: { next: rows.length > 1 ? `/api/v1/transactions?account.id=${A}&order=asc&limit=100&timestamp=gt:${rows[0]!.consensus_timestamp}` : null } };
      },
    } as unknown as Mirror;
    const gap = new OutgoingTransfers(A, USDC, at(3));
    await gap.poll(mirror, at(1), 10);
    expect(gap.done).toBe(true);
    expect(gap.transfers.map((x) => x.to)).toEqual(["0.0.8000071", "0.0.8000072"]);
  });
});

describe("red team 2, goal 3: the settlement audit", () => {
  it("A1: one transaction paying two machines counts each payer's debit once, across the ledgers", async () => {
    const T = `${ID.external}-1796431000-000000000`;
    const s = await start({
      prepare: (w) => {
        // one transfer: ID.external pays video-cut 0.05, ID.served (faucet money) pays the gateway 0.05;
        // a facilitator outside the scheme names ID.external as the payer of both calls
        w.mirror.addMessage(ID.videoCutLedger, revenueLine(ID.external, "50000", T, 1796431000), ts(1796431010), ID.videoCut);
        w.mirror.addMessage(ID.gatewayLedger, revenueLine(ID.external, "50000", T, 1796431001), ts(1796431011), ID.gateway);
        w.mirror.setSettlement(T, {
          debits: [
            { account: ID.external, amount: 50_000n },
            { account: ID.served, amount: 50_000n },
          ],
          credits: [
            { account: ID.videoCut, amount: 50_000n },
            { account: ID.gateway, amount: 50_000n },
          ],
        });
      },
    });
    const rows = (await linesOf(s, ID.external)).filter((l) => l.txId === T);
    // Before the fix: each ledger was audited alone, so ID.external's one 0.05 was counted twice as
    // external, and ID.served's faucet money disappeared into it.
    expect(rows.map((r) => r.settlement?.status).sort()).toEqual(["refused", "verified"]);
    expect(RevenueResponseSchema.parse((await s.get("/api/revenue")).json).totals.external).toBe("0.15");
  });

  it("held: a scheduled transfer not executed yet (its ScheduleCreate only) is never revenue", async () => {
    const T = `${ID.external}-1796431100-000000000`;
    const s = await start({
      prepare: (w) => {
        w.mirror.addMessage(ID.videoCutLedger, revenueLine(ID.external, "50000", T, 1796431100), ts(1796431110), ID.videoCut);
        w.mirror.setSettlement(T, { credits: [] });
      },
    });
    const [row] = (await linesOf(s, ID.external)).filter((l) => l.txId === T);
    expect(row!.settlement).toEqual({ status: "refused", reason: "the settlement did not credit the machine's account" });
  });

  it("held: mirror node errors (5xx, timeouts) leave an honest line pending, never refused, then it counts", async () => {
    const audit = new SettlementAudit({ tokenId: USDC });
    const txId = "0.0.8001-1796400000-000000000";
    const line = { account: "0.0.7001", counterparty: "0.0.8001", amount: 50_000n, at: 1_796_400_000 };
    let up = false;
    const mirror = {
      async getJson(path: string) {
        if (!up) throw new MirrorNodeError(`mirror node answered HTTP 503 for ${path}`, 503);
        return {
          transactions: [
            {
              transaction_id: txId,
              result: "SUCCESS",
              token_transfers: [
                { token_id: USDC, account: "0.0.8001", amount: -50_000 },
                { token_id: USDC, account: "0.0.7001", amount: 50_000 },
              ],
            },
          ],
        };
      },
    } as unknown as Mirror;
    let now = line.at + SETTLEMENT_GRACE_SECONDS * 10;
    for (let i = 0; i < 10; i++, now += 8) {
      await audit.refresh(mirror, [{ txId, at: line.at }], now);
      expect(audit.verdicts({ txId, lines: [line], now })[0]!.status).toBe("pending");
    }
    up = true;
    await audit.refresh(mirror, [{ txId, at: line.at }], now);
    expect(audit.verdicts({ txId, lines: [line], now })[0]).toEqual({ status: "verified", reason: null });
  });
});
