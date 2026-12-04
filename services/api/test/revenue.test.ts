import { writeFile } from "node:fs/promises";
import { keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { ABIS } from "../src/events.ts";
import { LedgerResponseSchema, RevenueResponseSchema } from "../src/schemas.ts";
import { hashscanLinksOk, start } from "./helpers.ts";
import { ID, KEYS, NOW, RULES_HASH, VAULT_ADDRESS, ts } from "./world.ts";

describe("GET /api/revenue (I12: external, funded by us, ours)", () => {
  it("never counts our accounts, our machines or the team's agents as external", async () => {
    const s = await start();
    const r = await s.get("/api/revenue");
    expect(r.status).toBe(200);
    const revenue = RevenueResponseSchema.parse(r.json);
    // External: one outside payer (0.05) and what a served address paid beyond its grant (0.05).
    expect(revenue.totals).toEqual({ external: "0.10", fundedByUs: "0.35", ours: "0.08", total: "0.53" });
    expect(revenue.classification).toMatchObject({ complete: true, missing: [], teamAccounts: 5, faucetServed: 2 });
    expect(revenue.faucetGrants).toEqual([
      { account: ID.served, granted: "0.50", spentWithUs: "0.20", link: expect.stringMatching(/^https:\/\/hashscan\.io\/testnet\/transaction\//) },
      { account: ID.servedSmall, granted: "0.10", spentWithUs: "0.10", link: expect.stringMatching(/^https:\/\/hashscan\.io\/testnet\/transaction\//) },
    ]);
    expect(hashscanLinksOk(r.json).ok).toBe(true);
  });

  it("classifies each payment line by its payer", async () => {
    const s = await start();
    const ledger = LedgerResponseSchema.parse((await s.get("/api/ledger?kind=revenue&limit=500")).json);
    const classOf = (payer: string) => ledger.lines.filter((l) => l.counterparty === payer).map((l) => l.payerClass);
    expect(classOf(ID.external)).toEqual(["external"]);
    expect(classOf(ID.served)).toEqual(["funded-by-us", "funded-by-us"]);
    expect(classOf(ID.servedSmall)).toEqual(["mixed"]);
    expect(classOf(ID.demoRunner)).toEqual(["funded-by-us"]);
    expect(classOf("0.0.7019101")).toEqual(["ours"]); // a team member
    expect(classOf(ID.videoCut)).toEqual(["ours"]); // our machine buying its AI plan
    expect(classOf(ID.agent)).toEqual(["ours"]); // the demo owner's agent: its owner's money
    const mixed = ledger.lines.find((l) => l.counterparty === ID.servedSmall)!;
    expect(mixed.split).toEqual({ external: "0.05", fundedByUs: "0.10", ours: "0.00" });
  });

  it("keeps a replaced or removed agent's past payments its owner's (I12)", async () => {
    const s = await start();
    const vault = { id: ID.vault, address: VAULT_ADDRESS };
    // The fleet host re-bears the agent: a new key is registered in the same vault, then removed.
    const second = privateKeyToAccount(keccak256(toBytes("sealcell indexer test: dca-1, born again")));
    s.world.mirror.addAccount("0.0.7019599", second.address, ts(NOW - 2000), 1_000_000_000n);
    s.world.mirror.addEvent(vault, ABIS.AgentVault, "AgentRegistered", { agent: second.address, host: KEYS.host.address, templateHash: RULES_HASH, rulesHash: RULES_HASH, bornAt: BigInt(NOW - 1900) }, ts(NOW - 1800));
    await s.indexer.refresh();
    const classOf = async (payer: string) =>
      LedgerResponseSchema.parse((await s.get("/api/ledger?kind=revenue&limit=500")).json)
        .lines.filter((l) => l.counterparty === payer)
        .map((l) => l.payerClass);
    expect(await classOf(ID.agent)).toEqual(["ours"]);
    s.world.mirror.addEvent(vault, ABIS.AgentVault, "AgentRemoved", { agent: second.address }, ts(NOW - 600));
    await s.indexer.refresh();
    expect(await classOf(ID.agent)).toEqual(["ours"]);
    expect(RevenueResponseSchema.parse((await s.get("/api/revenue")).json).totals.external).toBe("0.10");
  });

  it("says the classification is incomplete until our accounts are all configured", async () => {
    const s = await start();
    await writeFile(s.world.config.accountsFile, JSON.stringify({ team: [ID.owner], platform: [], operators: [], verifier: [], faucet: [ID.faucet], demoRunner: [], testAgents: [] }));
    await s.indexer.refresh();
    const revenue = RevenueResponseSchema.parse((await s.get("/api/revenue")).json);
    expect(revenue.classification.complete).toBe(false);
    expect(revenue.classification.missing).toEqual([
      "team accounts (1 of 5)",
      "platform account",
      "operator account",
      "verifier account (list it even if it is the platform's)",
      "demo button account",
    ]);
    // Without the demo button's account, its payment would look external: no external figure is served.
    expect(revenue.totals.external).toBeNull();
    expect(revenue.totals.total).toBe("0.53");
    expect(revenue.agents.every((a) => a.revenue.external === null)).toBe(true);
    const ledger = LedgerResponseSchema.parse((await s.get("/api/ledger?kind=revenue&limit=500")).json);
    expect(ledger.agents.every((a) => a.revenue.external === null)).toBe(true);
    expect(ledger.lines.every((l) => l.split === null || l.split.external === null)).toBe(true);
    const classes = new Set(ledger.lines.map((l) => l.payerClass));
    expect(classes.has("external")).toBe(false);
    expect(classes.has("mixed")).toBe(false);
    expect(ledger.lines.find((l) => l.counterparty === ID.demoRunner)?.payerClass).toBe("unclassified");
    // A team member not yet listed is not called an outside creator either.
    const skills = (await s.get("/api/skills")).json as { skills: Array<{ creator: { external: boolean | null } }> };
    expect(skills.skills.some((x) => x.creator.external === true)).toBe(false);
  });
});

describe("GET /api/ledger (the books of the sealed agents)", () => {
  it("lists the agents with their revenue and their three kinds of cost", async () => {
    const s = await start();
    const r = await s.get("/api/ledger");
    const ledger = LedgerResponseSchema.parse(r.json);
    const videoCut = ledger.agents.find((a) => a.name === "video-cut")!;
    expect(videoCut).toMatchObject({
      ledgerTopic: ID.videoCutLedger,
      role: "skill:video-cut",
      account: ID.videoCut,
      machineVerified: true,
      revenue: { external: "0.05", fundedByUs: "0.10", ours: "0.05", total: "0.20" },
      costs: { usdc: "0.0575", hbar: "0.05", offchainUsd: "1.46" },
      netUsdc: "0.1425",
      lines: 8,
      invalidMessages: 1,
    });
    expect(ledger.agents.map((a) => a.name).sort()).toEqual(["gateway", "video-cut"]);
    expect(ledger.total).toBe(13);
    expect(ledger.lines).toHaveLength(13);
    const offchain = ledger.lines.find((l) => l.kind === "offchain-cost" && l.vendor === "phala")!;
    expect(offchain).toMatchObject({ asset: "USD", amount: "1.46", txId: "offchain", link: null });
    expect(hashscanLinksOk(r.json).ok).toBe(true);
  });

  it("filters by agent and kind, newest first, with a limit", async () => {
    const s = await start();
    const ledger = LedgerResponseSchema.parse((await s.get("/api/ledger?agent=video-cut&kind=usdc-cost&limit=1")).json);
    expect(ledger.total).toBe(2);
    expect(ledger.lines).toHaveLength(1);
    expect(ledger.lines[0]).toMatchObject({ kind: "usdc-cost", counterparty: ID.creator, amount: "0.0425" });
    expect(ledger.agents.map((a) => a.name)).toEqual(["video-cut"]);
    expect((await s.get(`/api/ledger?agent=${ID.gatewayLedger}`)).status).toBe(200);
    expect((await s.get("/api/ledger?agent=nobody")).status).toBe(404);
  });
});
