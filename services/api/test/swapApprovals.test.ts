/**
 * The agent detail after the contracts review: the rules served from the exact `set-rules` text
 * (with `swapRoutes`), a swap approval shown as one swap on the exact route and minimum output
 * the vault recorded (`LargeSwapRequested`), the vault's own routes (`SwapRouteSet`) checked
 * against the published rules, and who paused the vault.
 */
import { encodeAbiParameters, keccak256 } from "viem";
import { describe, expect, it } from "vitest";
import { AgentDetailSchema, ApprovalRowSchema, FleetResponseSchema, parseRulesJson, rulesHashOfText } from "@am/sdk";
import { ABIS } from "../src/events.ts";
import { start, type Started } from "./helpers.ts";
import { ID, KEYS, NOW, RULES_HASH, RULES_TEXT, VAULT_ADDRESS, ts } from "./world.ts";

const vault = { id: ID.vault, address: VAULT_ADDRESS };
const SAUCER_USDC = "0x0000000000000000000000000000000000001549";
const WHBAR = "0x0000000000000000000000000000000000003ad2";
const ROUTER_V2 = "0x0000000000000000000000000000000000159398";
const PATH_V2 = `${SAUCER_USDC}000bb8${WHBAR.slice(2)}` as const;
const PATH_V1 = `${SAUCER_USDC}${WHBAR.slice(2)}` as const;
const routeKey = (venue: number, path: `0x${string}`) => keccak256(encodeAbiParameters([{ type: "uint8" }, { type: "bytes" }], [venue, path]));

async function detail(s: Started) {
  await s.indexer.refresh();
  const r = await s.get(`/api/agents/dca-1?owner=${ID.owner}`);
  expect(r.status).toBe(200);
  return AgentDetailSchema.parse(r.json);
}

/** `requestLargeSwap`: the vault emits `LargeRequested` (action 2 = swap) and `LargeSwapRequested` in one transaction. */
function swapRequest(s: Started, id: bigint, amountIn: bigint, amountOutMin: bigint, at: number, venue = 0, path: `0x${string}` = PATH_V2) {
  s.world.mirror.addEvent(vault, ABIS.AgentVault, "LargeRequested", { id, action: 2, token: SAUCER_USDC, to: ROUTER_V2, amount: amountIn }, ts(at), 0);
  s.world.mirror.addEvent(vault, ABIS.AgentVault, "LargeSwapRequested", { id, venue, path, amountOutMin }, ts(at), 1);
}

describe("the agent detail's rules", () => {
  it("serves the published set-rules text exactly, swapRoutes included, and its hash", async () => {
    const s = await start();
    const d = await detail(s);
    expect(d.rules).toEqual(parseRulesJson(RULES_TEXT));
    expect(d.rules?.swapRoutes.map((r) => r.venue)).toEqual(["V2", "V1"]);
    expect(d.rulesHash).toBe(rulesHashOfText(RULES_TEXT));
    expect(d.rulesHash).toBe(RULES_HASH);
    expect(d.alerts.map((a) => a.text)).not.toContain("Its vault's swap routes differ from its published rules");
  });

  it("warns when the vault's own routes (SwapRouteSet) differ from the published rules", async () => {
    const s = await start();
    // The owner removes the V1 route on the vault without publishing new rules.
    s.world.mirror.addEvent(vault, ABIS.AgentVault, "SwapRouteSet", { routeKey: routeKey(1, PATH_V1), venue: 1, path: PATH_V1, allowed: false, minRate: 0n }, ts(NOW - 60));
    let d = await detail(s);
    expect(d.alerts.find((a) => a.text === "Its vault's swap routes differ from its published rules")).toMatchObject({ kind: "other" });
    // Allowed again with a floor the rules do not have: still different.
    s.world.mirror.addEvent(vault, ABIS.AgentVault, "SwapRouteSet", { routeKey: routeKey(1, PATH_V1), venue: 1, path: PATH_V1, allowed: true, minRate: 5n }, ts(NOW - 50));
    d = await detail(s);
    expect(d.alerts.some((a) => a.text === "Its vault's swap routes differ from its published rules")).toBe(true);
    // Back to the published floor: the warning goes.
    s.world.mirror.addEvent(vault, ABIS.AgentVault, "SwapRouteSet", { routeKey: routeKey(1, PATH_V1), venue: 1, path: PATH_V1, allowed: true, minRate: 0n }, ts(NOW - 40));
    d = await detail(s);
    expect(d.alerts.some((a) => a.text === "Its vault's swap routes differ from its published rules")).toBe(false);
  });
});

describe("a swap approval (I18): one swap on the exact route and minimum output the agent asked for", () => {
  it("shows a pending swap request with its venue, path, tokens and minimum output, valid against the sdk", async () => {
    const s = await start();
    swapRequest(s, 4n, 1_500_000n, 2_900_000_000n, NOW - 300);
    s.world.mirror.addMessage(ID.journal, { v: 1, type: "approval-request", id: "4", amount: "1500000", tokenId: "0.0.5449", expiresAt: NOW - 300 + 3600 }, ts(NOW - 299), ID.agent);
    const d = await detail(s);
    const row = d.approvals.find((a) => a.id === "4")!;
    expect(ApprovalRowSchema.parse(row)).toEqual({
      id: "4",
      amount: "1.50",
      symbol: "USDC",
      expiresAt: new Date((NOW - 300 + 3600) * 1000).toISOString(),
      status: "pending",
      tokenId: "0.0.5449",
      action: "swap",
      swap: { venue: "V2", path: PATH_V2, tokenIn: "0.0.5449", tokenOut: "0.0.15058", symbolOut: "WHBAR", minimumOut: "29.00" },
    });
    // The fleet row (what the panel lists) is still valid with the detail's new fields.
    const fleet = FleetResponseSchema.parse((await s.get(`/api/fleet?owner=${ID.owner}`)).json);
    expect(fleet.agents.map((a) => a.name)).toEqual(["dca-1"]);
  });

  it("takes the vault's terms, not the journal's, and lists a request the journal never announced", async () => {
    const s = await start();
    swapRequest(s, 5n, 2_000_000n, 1n, NOW - 200, 1, PATH_V1);
    // The journal says another amount: the vault wins.
    s.world.mirror.addMessage(ID.journal, { v: 1, type: "approval-request", id: "5", amount: "9000000", tokenId: "0.0.5449", expiresAt: NOW - 200 + 3600 }, ts(NOW - 199), ID.agent);
    swapRequest(s, 6n, 1_000_000n, 1_900_000_000n, NOW - 100);
    const d = await detail(s);
    expect(d.approvals.map((a) => [a.id, a.status])).toEqual([
      ["6", "pending"],
      ["5", "expired"], // replaced by 6, the latest swap request
    ]);
    expect(d.approvals.find((a) => a.id === "5")).toMatchObject({ amount: "2.00", swap: { venue: "V1", path: PATH_V1, minimumOut: "0.00000001" } });
  });

  it("keeps the swap's terms once approved and executed", async () => {
    const s = await start();
    swapRequest(s, 7n, 1_500_000n, 2_900_000_000n, NOW - 300);
    s.world.mirror.addEvent(vault, ABIS.AgentVault, "LargeApproved", { id: 7n, validUntil: BigInt(NOW + 1500) }, ts(NOW - 200));
    let row = (await detail(s)).approvals.find((a) => a.id === "7");
    expect(row).toMatchObject({ status: "approved", swap: { minimumOut: "29.00" } });
    s.world.mirror.addEvent(vault, ABIS.AgentVault, "LargeExecuted", { id: 7n }, ts(NOW - 100));
    row = (await detail(s)).approvals.find((a) => a.id === "7");
    expect(row).toMatchObject({ status: "executed", action: "swap", swap: { venue: "V2" } });
  });
});

describe("who paused the vault", () => {
  const SENTINEL = "0x5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e";

  it("says the Sentinel when the vault's guardian of that moment paused it, even if the guardian changed since", async () => {
    const s = await start();
    s.world.mirror.addEvent(vault, ABIS.AgentVault, "GuardianSet", { guardian: SENTINEL }, ts(NOW - 400));
    s.world.mirror.addEvent(vault, ABIS.AgentVault, "PausedBy", { by: SENTINEL }, ts(NOW - 300));
    s.world.mirror.addEvent(vault, ABIS.AgentVault, "GuardianSet", { guardian: "0x0000000000000000000000000000000000000000" }, ts(NOW - 200));
    const d = await detail(s);
    expect(d.state).toBe("paused");
    expect(d.pausedBy).toBe("sentinel");
  });

  it("says the owner for the owner's pause, and nothing for anyone else", async () => {
    const s = await start();
    s.world.mirror.addEvent(vault, ABIS.AgentVault, "PausedBy", { by: KEYS.owner.address }, ts(NOW - 300));
    expect((await detail(s)).pausedBy).toBe("owner");
    const t = await start();
    t.world.mirror.addEvent(vault, ABIS.AgentVault, "PausedBy", { by: SENTINEL }, ts(NOW - 300)); // not the guardian
    const d = await detail(t);
    expect(d.state).toBe("paused");
    expect(d.pausedBy).toBeUndefined();
  });
});
