/**
 * The faucet's served list (`served.jsonl`, docs/contracts/services.md) in the I12 classes: a
 * grant `sent` or `pending` counts as funded by us, once even when the mirror node also shows its
 * transfer; an address-only line is matched to its account; a bad line is skipped and said.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readServedFile } from "../src/faucetServed.ts";
import { LedgerResponseSchema, RevenueResponseSchema } from "../src/schemas.ts";
import { start } from "./helpers.ts";
import { ID } from "./world.ts";

const line = (fields: Record<string, unknown>) =>
  JSON.stringify({ hbar: "1", usdc: "0.50", funder: ID.faucet, at: "2026-12-04T10:00:00.000Z", ...fields });
const LATE_ADDRESS = "0x7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a";

describe("the faucet's served list (I12)", () => {
  it("counts sent and pending grants as funded by us, each transaction once", async () => {
    const s = await start();
    const path = join(s.world.dir, "served.jsonl");
    await writeFile(
      path,
      [
        // The grant the mirror node already shows for ID.served (its transaction id): not counted twice.
        line({ address: "0x1111111111111111111111111111111111111111", account: ID.served, usdcBaseUnits: "500000", txId: `${ID.faucet}-1796399998-000000007`, status: "sent" }),
        // A pending grant to the outside payer (its transfer not on the mirror node): funded by us, up to 0.02.
        line({ address: "0x2222222222222222222222222222222222222222", account: ID.external, usdcBaseUnits: "20000", txId: `${ID.faucet}-1796399000-000000001`, status: "pending" }),
        // The same pending line written twice by mistake: once.
        line({ address: "0x2222222222222222222222222222222222222222", account: ID.external, usdcBaseUnits: "20000", txId: `${ID.faucet}-1796399000-000000001`, status: "pending" }),
        "not json",
        line({ address: "0xNOT", account: null, usdcBaseUnits: "1", txId: "x" }),
        "",
      ].join("\n"),
    );
    s.world.config.faucetServedFile = path;
    await s.indexer.refresh();
    const revenue = RevenueResponseSchema.parse((await s.get("/api/revenue")).json);
    // Before: external 0.10, funded 0.35. The outside payer's 0.05 is now 0.02 funded + 0.03 external.
    expect(revenue.totals).toEqual({ external: "0.08", fundedByUs: "0.37", ours: "0.08", total: "0.53" });
    expect(revenue.faucetGrants.find((g) => g.account === ID.served)?.granted).toBe("0.50");
    expect(revenue.faucetGrants.find((g) => g.account === ID.external)).toMatchObject({ granted: "0.02", spentWithUs: "0.02" });
    const ledger = LedgerResponseSchema.parse((await s.get("/api/ledger?kind=revenue&limit=500")).json);
    expect(ledger.lines.filter((l) => l.counterparty === ID.external).map((l) => l.payerClass)).toEqual(["mixed"]);
    const health = (await s.get("/api/health")).json as { issues: string[] };
    expect(health.issues).toContain("the faucet's served list: 2 line(s) not in its format were skipped");
  });

  it("finds the account of a line that has only an address, once the network created it", async () => {
    const s = await start();
    const path = join(s.world.dir, "served.jsonl");
    await writeFile(path, `${line({ address: LATE_ADDRESS, account: null, usdcBaseUnits: "50000", txId: `${ID.faucet}-1796399100-000000002`, status: "pending" })}\n`);
    s.world.config.faucetServedFile = path;
    await s.indexer.refresh();
    let health = (await s.get("/api/health")).json as { issues: string[] };
    expect(health.issues).toContain("the faucet's served list: 1 address(es) have no Hedera account yet");
    // The hollow account appears (here: the outside payer's alias), and is looked up again after a minute.
    s.world.mirror.addAccount("0.0.8000077", LATE_ADDRESS, "1796399200.000000000", 100_000_000n);
    s.world.mirror.addMessage(ID.videoCutLedger, { v: 1, type: "ledger-line", line: { kind: "revenue", amount: "50000", asset: "USDC", counterparty: "0.0.8000077", txId: "0.0.8000077-1796450000-000000000", receiptHash: `0x${"ab".repeat(32)}`, at: 1796450000 } }, "1796450010.000000000", ID.videoCut);
    s.setNow(1796458890 + 120);
    await s.indexer.refresh();
    health = (await s.get("/api/health")).json as { issues: string[] };
    expect(health.issues.some((i) => i.includes("no Hedera account yet"))).toBe(false);
    const ledger = LedgerResponseSchema.parse((await s.get("/api/ledger?kind=revenue&limit=500")).json);
    expect(ledger.lines.find((l) => l.counterparty === "0.0.8000077")?.payerClass).toBe("funded-by-us");
  });

  it("reads nothing from an absent file, and keeps a line's status optional (old lines are sent)", async () => {
    const s = await start();
    expect(await readServedFile(join(s.world.dir, "none.jsonl"))).toEqual({ kind: "absent" });
    const path = join(s.world.dir, "old.jsonl");
    await writeFile(path, `${line({ address: LATE_ADDRESS, account: "0.0.5", usdcBaseUnits: "1", txId: "a" })}\n`);
    const read = await readServedFile(path);
    expect(read).toMatchObject({ kind: "read", skipped: 0, truncated: false, lines: [{ account: "0.0.5" }] });
    expect(read.kind === "read" ? read.lines[0]?.status : "x").toBeUndefined();
  });
});
