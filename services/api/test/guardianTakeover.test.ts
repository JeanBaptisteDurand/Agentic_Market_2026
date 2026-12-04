/**
 * I12: `setGuardian` is owner-only but takes any address, without a certificate. An outsider's
 * vault (older than ours) naming our agent's key as its guardian must not make that agent's
 * payments count as the outsider's, hence external.
 */
import { describe, expect, it } from "vitest";
import { createMirrorNodeClient } from "@am/sdk";
import { createApp } from "../src/app.ts";
import { ABIS } from "../src/events.ts";
import { Indexer } from "../src/indexer.ts";
import { LedgerResponseSchema, RevenueResponseSchema } from "../src/schemas.ts";
import { ID, KEYS, NOW, buildWorld, ts } from "./world.ts";

const longZero = (id: string) => `0x${BigInt(id.split(".")[2]!).toString(16).padStart(40, "0")}` as `0x${string}`;

async function run(outsiderGuardian: boolean) {
  const world = await buildWorld();
  const m = world.mirror;
  if (outsiderGuardian) {
    const vault = { id: "0.0.7777777", address: "0x00000000000000000000000000000000deadbeef" as const };
    m.addContract(vault.id, vault.address);
    m.addAccount("0.0.7777000", KEYS.creator.address, ts(1796000000), 1n);
    // Older than the demo owner's vault, and its only event names our agent's key as guardian.
    m.addEvent({ id: ID.factory, address: longZero(ID.factory) }, ABIS.AgentVaultFactory, "VaultCreated", { owner: KEYS.creator.address, vault: vault.address, rulesHash: `0x${"11".repeat(32)}` }, ts(1796338000));
    m.addEvent(vault, ABIS.AgentVault, "GuardianSet", { guardian: KEYS.agent.address }, ts(1796458000));
  }
  const mirror = createMirrorNodeClient({ baseUrl: world.config.mirrorNodeUrl, fetch: world.mirror.fetch });
  const indexer = new Indexer({ config: world.config, mirror, now: () => NOW * 1000 });
  await indexer.refresh();
  await indexer.refresh();
  const app = createApp(indexer);
  const get = async (path: string) => JSON.parse(await (await app.request(`http://api.test${path}`)).text());
  const classes = LedgerResponseSchema.parse(await get("/api/ledger?kind=revenue&limit=500"))
    .lines.filter((l) => l.counterparty === ID.agent)
    .map((l) => l.payerClass);
  const totals = RevenueResponseSchema.parse(await get("/api/revenue")).totals;
  return { classes, totals };
}

describe("a guardian named by another owner (I12)", () => {
  it("does not move our agent's payments to that owner", async () => {
    const before = await run(false);
    expect(before.classes.length).toBeGreaterThan(0);
    expect(before.classes.every((c) => c === "ours")).toBe(true);
    expect(await run(true)).toEqual(before);
  });
});
