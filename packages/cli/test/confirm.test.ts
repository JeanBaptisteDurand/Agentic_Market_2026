import { z } from "zod";
import { describe, expect, it, vi } from "vitest";
import type { ConfirmRequest } from "../src/mcp/fleet/index.ts";
import { baseDeps, call, connect } from "./mcpHarness.ts";

const TYPE_BUDGET: ConfirmRequest = {
  message: "Launch dca-1: total budget 14 USDC + 2.80 USDC AI + 25 HBAR, signed by your owner wallet.",
  requiredField: { kind: "type-exact", name: "budget", title: "Type the total budget to confirm", mustEqual: "14 USDC + 2.80 USDC AI + 25 HBAR" },
};
const TICK: ConfirmRequest = {
  message: "This will try to spend 200 USDC; the vault should refuse.",
  requiredField: { kind: "checkbox", name: "confirm", title: "I confirm" },
};

/** A fake fleet spend, as lane C's tools will do it: confirm first, then spend. */
async function spendThroughTool(dialog: Parameters<typeof connect>[1], request: ConfirmRequest) {
  const { deps } = await baseDeps();
  const session = await connect(deps, dialog);
  const spend = vi.fn();
  session.server.registerTool("test_fleet_spend", { inputSchema: { agent: z.string() } }, async () => {
    const answer = await session.fleetContext.confirm(request);
    if (answer !== true && (typeof answer !== "object" || !answer.confirmed)) return { content: [{ type: "text", text: "nothing signed" }], isError: true };
    spend();
    return { content: [{ type: "text", text: "signed" }] };
  });
  session.server.sendToolListChanged();
  const result = await session.client.callTool({ name: "test_fleet_spend", arguments: { agent: "dca-1" } });
  await session.close();
  return { spend, shown: session.shown, result };
}

describe("I15: a fleet spend needs the dialog's mandatory field", () => {
  it("declined: nothing is spent", async () => {
    const { spend, shown } = await spendThroughTool({ action: "decline" }, TYPE_BUDGET);
    expect(shown).toHaveBeenCalledTimes(1);
    expect(spend).not.toHaveBeenCalled();
  });

  it("cancelled: nothing is spent", async () => {
    const { spend } = await spendThroughTool({ action: "cancel" }, TICK);
    expect(spend).not.toHaveBeenCalled();
  });

  it("accepted without the field (a host that answers by itself, OpenCode 2 bug 63463): nothing is spent", async () => {
    const { spend } = await spendThroughTool({ action: "accept", content: {} }, TYPE_BUDGET);
    expect(spend).not.toHaveBeenCalled();
  });

  it("accepted with an empty or a wrong value: nothing is spent", async () => {
    expect((await spendThroughTool({ action: "accept", content: { budget: "" } }, TYPE_BUDGET)).spend).not.toHaveBeenCalled();
    expect((await spendThroughTool({ action: "accept", content: { budget: "140 USDC + 2.80 USDC AI + 25 HBAR" } }, TYPE_BUDGET)).spend).not.toHaveBeenCalled();
    expect((await spendThroughTool({ action: "accept", content: { confirm: false } }, TICK)).spend).not.toHaveBeenCalled();
  });

  it("a host that cannot show a dialog: refused, nothing is spent", async () => {
    const { spend, shown } = await spendThroughTool(null, TICK);
    expect(shown).not.toHaveBeenCalled();
    expect(spend).not.toHaveBeenCalled();
  });

  it("the right typed value (spacing and case aside) or the ticked box: the spend goes on", async () => {
    expect((await spendThroughTool({ action: "accept", content: { budget: "  14 usdc +  2.80 USDC AI + 25 HBAR " } }, TYPE_BUDGET)).spend).toHaveBeenCalledTimes(1);
    expect((await spendThroughTool({ action: "accept", content: { confirm: true } }, TICK)).spend).toHaveBeenCalledTimes(1);
  });

  it("always asks with at least one mandatory field, unticked by default", async () => {
    const { shown } = await spendThroughTool({ action: "decline" }, TICK);
    const params = shown.mock.calls[0]?.[0] as { requestedSchema: { properties: Record<string, { type: string; default?: unknown }>; required: string[] } };
    expect(params.requestedSchema.required).toEqual(["confirm"]);
    expect(params.requestedSchema.properties.confirm).toMatchObject({ type: "boolean", default: false });
    const typed = await spendThroughTool({ action: "decline" }, TYPE_BUDGET);
    const typedParams = typed.shown.mock.calls[0]?.[0] as { message: string; requestedSchema: { required: string[]; properties: Record<string, { type: string }> } };
    expect(typedParams.requestedSchema.required).toEqual(["budget"]);
    expect(typedParams.requestedSchema.properties.budget?.type).toBe("string");
    expect(typedParams.message).toContain("14 USDC + 2.80 USDC AI + 25 HBAR");
  });

  it("refuses a malformed request (no field, empty value) without showing anything", async () => {
    const { deps } = await baseDeps();
    const session = await connect(deps, { action: "accept", content: { x: true } });
    const bad = { message: "spend", requiredField: { kind: "type-exact", name: "budget", title: "Type it", mustEqual: "  " } } as ConfirmRequest;
    expect(await session.confirmer.confirmWithOutcome(bad)).toBe("invalid");
    expect(await session.confirmer.confirmWithOutcome({ ...TICK, requiredField: { kind: "checkbox", name: "", title: "I confirm" } })).toBe("invalid");
    expect(session.shown).not.toHaveBeenCalled();
    await session.close();
  });

  it("tells the reasons apart for the fleet tools' error codes", async () => {
    const { deps } = await baseDeps();
    const unsupported = await connect(deps, null);
    expect(await unsupported.confirmer.confirmWithOutcome(TICK)).toBe("unsupported");
    expect(await unsupported.confirmer.confirmAnswer(TICK)).toEqual({ confirmed: false, reason: "unsupported" });
    await unsupported.close();
    const declined = await connect(deps, { action: "decline" });
    expect(await declined.confirmer.confirmWithOutcome(TICK)).toBe("declined");
    expect(await declined.confirmer.confirmAnswer(TICK)).toEqual({ confirmed: false, reason: "declined" });
    await declined.close();
    const wrong = await connect(deps, { action: "accept", content: { confirm: false } });
    expect(await wrong.confirmer.confirmAnswer(TICK)).toEqual({ confirmed: false, reason: "invalid" });
    await wrong.close();
    const right = await connect(deps, { action: "accept", content: { confirm: true } });
    expect(await right.confirmer.confirmAnswer(TICK)).toEqual({ confirmed: true });
    await right.close();
  });
});

describe("the MCP server's tools", () => {
  it("lists the skill, wallet and store tools, and gives the fleet tools their context", async () => {
    const { deps, config } = await baseDeps();
    const session = await connect(deps, null);
    const names = (await session.client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["skill_search", "skill_add", "skill_run", "skill_rate", "wallet_status", "proofs", "store_publish"]));
    expect(session.fleetContext).toMatchObject({ configDir: config.configDir, apiBaseUrl: config.apiBaseUrl, mirrorNodeUrl: config.mirrorNodeUrl });
    expect(session.fleetContext.jsonRpcUrls).toEqual(["https://testnet.hashio.io/api", "https://296.rpc.thirdweb.com"]);
    expect("deployments" in session.fleetContext).toBe(true); // read by the fleet tools of lane C
    const publish = await call(session.client, "store_publish", { folder: "." });
    expect(publish.isError).toBe(true);
    expect(publish.structured.error?.code).toBe("not-supported");
    await session.close();
  });
});
