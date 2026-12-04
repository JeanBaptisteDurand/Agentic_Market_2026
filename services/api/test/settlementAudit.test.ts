/**
 * The settlement audit's look-ups (review of 4/12, finding 5): a line whose settlement has not been
 * read yet is `pending`, never `refused` (an indexer restart, a backlog over one refresh's
 * look-ups); a miss refuses only when the look-up came after the grace; settlements that are never
 * found stop being asked after a few misses and cannot starve newer lines.
 */
import { describe, expect, it } from "vitest";
import type { Mirror } from "../src/chain.ts";
import { SETTLEMENT_GRACE_SECONDS, SETTLEMENT_MAX_MISSES, SettlementAudit } from "../src/settlementAudit.ts";

const USDC = "0.0.429274";
const MACHINE = "0.0.7001";
const PAYER = "0.0.8001";
const NOW = 1_796_500_000;
const tx = (n: number) => `${PAYER}-${1_796_400_000 + n}-000000000`;

/** A mirror node that knows the settlements in `honest` (0.05 from PAYER to MACHINE each) and nothing else. */
function mirrorOf(honest: Set<string>) {
  const asked: string[] = [];
  const mirror = {
    async getJson(path: string) {
      const id = path.split("/").pop()!;
      asked.push(id);
      if (!honest.has(id)) return null;
      return {
        transactions: [
          {
            transaction_id: id,
            result: "SUCCESS",
            token_transfers: [
              { token_id: USDC, account: PAYER, amount: -50_000 },
              { token_id: USDC, account: MACHINE, amount: 50_000 },
            ],
          },
        ],
      };
    },
  } as unknown as Mirror;
  return { mirror, asked };
}

const verdictOf = (audit: SettlementAudit, txId: string, at: number, now = NOW) =>
  audit.verdicts({ account: MACHINE, txId, lines: [{ counterparty: PAYER, amount: 50_000n, at }], now })[0];

describe("the settlement audit's look-ups", () => {
  it("after a restart, an old line not read yet is pending, then verified once read", async () => {
    const audit = new SettlementAudit({ tokenId: USDC });
    const old = NOW - 3_600;
    // Before the fix: refused ("the settlement is not on the mirror node") until the audit caught up
    expect(verdictOf(audit, tx(1), old)).toEqual({ status: "pending", reason: "the settlement has not been read on the mirror node yet" });
    const { mirror } = mirrorOf(new Set([tx(1)]));
    await audit.refresh(mirror, [{ txId: tx(1), at: old }], NOW);
    expect(verdictOf(audit, tx(1), old)).toEqual({ status: "verified", reason: null });
  });

  it("a backlog larger than one refresh's look-ups stays pending, not refused, until it is read", async () => {
    const audit = new SettlementAudit({ tokenId: USDC, maxLookups: 10 });
    const ids = Array.from({ length: 25 }, (_, i) => tx(i));
    const items = ids.map((txId, i) => ({ txId, at: NOW - 3_600 + i }));
    const { mirror } = mirrorOf(new Set(ids));
    await audit.refresh(mirror, items, NOW);
    expect(ids.map((id, i) => verdictOf(audit, id, items[i]!.at)!.status).filter((s) => s === "refused")).toEqual([]);
    await audit.refresh(mirror, items, NOW + 8);
    await audit.refresh(mirror, items, NOW + 16);
    expect(ids.every((id, i) => verdictOf(audit, id, items[i]!.at)!.status === "verified")).toBe(true);
  });

  it("a miss within the grace keeps the line pending; a miss after it refuses; after a few misses it is never asked again", async () => {
    const audit = new SettlementAudit({ tokenId: USDC });
    const { mirror, asked } = mirrorOf(new Set());
    const at = NOW - 10;
    await audit.refresh(mirror, [{ txId: tx(1), at }], NOW);
    expect(verdictOf(audit, tx(1), at)!.status).toBe("pending");
    let now = at + SETTLEMENT_GRACE_SECONDS + 1;
    for (let i = 0; i < SETTLEMENT_MAX_MISSES + 3; i++) {
      await audit.refresh(mirror, [{ txId: tx(1), at }], now);
      now += 8;
    }
    expect(verdictOf(audit, tx(1), at, now)).toEqual({ status: "refused", reason: "the settlement is not on the mirror node" });
    expect(asked.filter((id) => id === tx(1))).toHaveLength(1 + SETTLEMENT_MAX_MISSES);
  });

  it("settlements that are never found cannot starve a newer honest line", async () => {
    const audit = new SettlementAudit({ tokenId: USDC });
    const missing = Array.from({ length: 100 }, (_, i) => ({ txId: tx(i), at: NOW - 3_600 + i }));
    const honest = { txId: tx(500), at: NOW - 30 };
    const { mirror } = mirrorOf(new Set([honest.txId]));
    await audit.refresh(mirror, missing, NOW);
    for (let i = 1; i <= 10; i++) {
      // Before the fix: the 100 missing ids took every look-up, the honest line was never read and
      // was refused once past the grace
      await audit.refresh(mirror, [...missing, honest], NOW + i * 8);
      if (i === 1) expect(verdictOf(audit, honest.txId, honest.at, NOW + 8)!.status).toBe("verified");
    }
    expect(verdictOf(audit, honest.txId, honest.at, NOW + SETTLEMENT_GRACE_SECONDS * 2)).toEqual({ status: "verified", reason: null });
  });
});
