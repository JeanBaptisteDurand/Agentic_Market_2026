/**
 * The MCP server gives the fleet tools the dialog's exact outcome (`confirmer.confirmAnswer`): a
 * real server and client in memory, the real confirmation dialog, and lane C's tools on their
 * offline fakes. I15: a declined, empty, wrong or unsupported dialog signs nothing, with its exact
 * error code; the right typed value lets the launch go on.
 */
import type { ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import { createFleetTools } from "../src/mcp/fleet/tools.ts";
import { fakeFleet } from "../src/mcp/fleet/test/fakes.ts";
import { baseDeps, connect } from "./mcpHarness.ts";

const SENTENCE = "buy HBAR every hour when it's cheap, max 2 USDC a day, for a week";

async function launchThroughDialog(dialog: ElicitResult | null) {
  const { deps } = await baseDeps();
  const session = await connect(deps, dialog);
  const f = fakeFleet();
  const tools = createFleetTools({ ...f.deps, confirm: session.fleetContext.confirm });
  const plan = await tools.call("fleet_plan", { instruction: SENTENCE });
  if (!plan.ok || !("draft" in plan)) throw new Error("plan failed");
  const out = await tools.call("fleet_launch", { draftId: plan.draft.draftId });
  await session.close();
  return { out, f, shown: session.shown };
}

describe("the MCP server's confirmation, as the fleet tools get it", () => {
  const refusals: Array<{ name: string; dialog: ElicitResult | null; code: string }> = [
    { name: "declined", dialog: { action: "decline" }, code: "confirmation-declined" },
    { name: "cancelled", dialog: { action: "cancel" }, code: "confirmation-declined" },
    // The MCP SDK itself rejects an answer that misses a required field: an error, counted as declined.
    { name: "accepted without the field", dialog: { action: "accept", content: {} }, code: "confirmation-declined" },
    { name: "a wrong budget", dialog: { action: "accept", content: { totalBudget: "140" } }, code: "confirmation-invalid" },
    { name: "a host without dialogs", dialog: null, code: "confirmation-unsupported" },
  ];
  for (const { name, dialog, code } of refusals) {
    it(`${name} → ${code}, nothing signed`, async () => {
      const { out, f } = await launchThroughDialog(dialog);
      expect(out).toMatchObject({ ok: false, error: { code } });
      expect(f.ops).toEqual([]);
      expect(f.opened).toEqual([]);
    });
  }

  it("the right typed budget confirms, and the launch signs", async () => {
    const { out, f, shown } = await launchThroughDialog({ action: "accept", content: { totalBudget: "14" } });
    expect(shown).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ ok: true });
    expect(f.ops.length).toBeGreaterThan(0);
  });

  it("passes the parsed deployments file and the fleet host URL", async () => {
    const { deps, config } = await baseDeps();
    const session = await connect(deps, null);
    expect(session.fleetContext.deployments).toBe(config.deployments);
    expect(session.fleetContext.fleetHostUrl).toBe(config.fleetHostUrl);
    await session.close();
  });
});
