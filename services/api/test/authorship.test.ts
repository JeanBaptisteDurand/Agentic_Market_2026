import { keccak256, toBytes } from "viem";
import { describe, expect, it } from "vitest";
import { LedgerResponseSchema, MachinesResponseSchema, RevenueResponseSchema, SkillsResponseSchema } from "../src/schemas.ts";
import { start } from "./helpers.ts";
import { ID, KEYS, NOW, ts } from "./world.ts";

const h = (label: string) => keccak256(toBytes(label));

describe("who wrote it: only the expected writer's messages count", () => {
  it("ignores a ledger line that another account paid for, even a well-formed one", async () => {
    const s = await start();
    const before = RevenueResponseSchema.parse((await s.get("/api/revenue")).json).totals;
    s.world.mirror.addMessage(
      ID.videoCutLedger,
      { v: 1, type: "ledger-line", line: { kind: "revenue", amount: "9000000", asset: "USDC", counterparty: ID.external, txId: `${ID.external}-${NOW - 50}-000000000`, receiptHash: h("forged"), at: NOW - 50 } },
      ts(NOW - 40),
      ID.external,
    );
    await s.indexer.refresh();
    expect(RevenueResponseSchema.parse((await s.get("/api/revenue")).json).totals).toEqual(before);
    const ledger = LedgerResponseSchema.parse((await s.get("/api/ledger?agent=video-cut")).json);
    expect(ledger.agents[0]!.invalidMessages).toBe(2);
    expect(ledger.lines.some((l) => l.amount === "9.00")).toBe(false);
  });

  it("shows only the verify report whose hash SkillRegistry holds", async () => {
    const s = await start();
    s.world.mirror.addMessage(
      ID.verifyTopic,
      { v: 1, type: "verify-report", skill: "trapped-demo", version: "1.0.0", status: "verified", reportHash: h("forged report"), reportUrl: "https://reports.test/forged.json", measuredImageId: h("x"), measuredPackageHash: h("y"), findings: [], setStatusTxId: null },
      ts(NOW - 30),
      ID.external,
    );
    await s.indexer.refresh();
    const trapped = SkillsResponseSchema.parse((await s.get("/api/skills")).json).skills.find((x) => x.id === "trapped-demo")!;
    expect(trapped.report).toMatchObject({ status: "flagged", reportHash: h("report trapped"), findings: ["network", "reads-outside-in"] });
  });

  it("ignores a machine proof that the platform did not write", async () => {
    const s = await start();
    s.world.mirror.addMessage(
      ID.machinesTopic,
      { v: 1, type: "machine-proof", role: "inference", address: KEYS.gateway.address.toLowerCase(), hpkePublicKey: h("hpke"), composeHash: h("c"), quote: "AAAA", osImage: "dstack-9.9.9", vmSize: "tdx.huge" },
      ts(NOW - 20),
      ID.external,
    );
    await s.indexer.refresh();
    const gateway = MachinesResponseSchema.parse((await s.get("/api/machines")).json).machines.find((m) => m.account === ID.gateway)!;
    expect(gateway).toMatchObject({ systemImage: "dstack-0.6.6", vmSize: "tdx.small", proof: { sequence: 1 } });
  });
});
