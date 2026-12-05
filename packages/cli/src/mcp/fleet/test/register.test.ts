import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { FLEET_TOOL_NAMES, FleetListOutputSchema } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { FLEET_TOOL_DESCRIPTIONS, registerFleetTools, type FleetToolContext } from "../index.ts";
import { fakeFleet, OWNER_ACCOUNT } from "./fakes.ts";

async function connected(confirm: FleetToolContext["confirm"] = async () => true) {
  const f = fakeFleet();
  const server = new McpServer({ name: "fleet-test", version: "0.0.0" });
  const ctx: FleetToolContext = {
    configDir: f.configDir,
    apiBaseUrl: "https://domain-not-chosen.invalid",
    fleetHostUrl: "https://fleet-host.invalid",
    jsonRpcUrls: [],
    mirrorNodeUrl: "https://mirror.invalid",
    confirm,
    deployments: f.deps.deployments,
  };
  const { confirm: _ignored, ...fakeDeps } = f.deps;
  registerFleetTools(server, ctx, { ...fakeDeps, indexerFleet: null });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "fleet-test-client", version: "0.0.0" });
  await client.connect(clientTransport);
  return { f, client, server };
}

describe("registerFleetTools", () => {
  it("registers the twelve tools with our descriptions and their input schemas", async () => {
    const { client } = await connected();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...FLEET_TOOL_NAMES].sort());
    for (const tool of tools) expect(tool.description).toBe(FLEET_TOOL_DESCRIPTIONS[tool.name as keyof typeof FLEET_TOOL_DESCRIPTIONS]);
    const stop = tools.find((t) => t.name === "fleet_stop")!;
    expect(Object.keys(stop.inputSchema.properties ?? {}).sort()).toEqual(["agent", "zeroAllowances"]);
    expect(tools.find((t) => t.name === "fleet_plan")!.description).toMatch(/recommends nothing/);
    // the vault test is filmed in the chat: its description never says a check was skipped (VIDEO § 5)
    expect(FLEET_TOOL_DESCRIPTIONS.fleet_test_vault).not.toMatch(/skip/i);
  });

  it("answers with structuredContent and a JSON text, and isError when ok is false", async () => {
    const { client } = await connected();
    const list = await client.callTool({ name: "fleet_list", arguments: {} });
    expect(list.isError).toBe(false);
    expect(FleetListOutputSchema.parse(list.structuredContent)).toMatchObject({ ok: true, owner: OWNER_ACCOUNT });
    const text = (list.content as Array<{ type: string; text: string }>)[0]!.text;
    expect(JSON.parse(text)).toEqual(list.structuredContent);
    const missing = await client.callTool({ name: "fleet_pause", arguments: { agent: "dca-9" } });
    expect(missing.isError).toBe(true);
    expect(missing.structuredContent).toMatchObject({ ok: false, error: { code: "unknown-agent" } });
  });

  it("refuses unknown parameters (strict inputs)", async () => {
    const { client } = await connected();
    const result = await client.callTool({ name: "fleet_pause", arguments: { agent: "dca-1", amount: "5" } });
    expect(result.isError).toBe(true);
  });

  it("goes through the context's dialog for a spend, from a model call as from a panel button", async () => {
    const asked: string[] = [];
    const { client, f } = await connected(async (request) => {
      asked.push(request.requiredField.kind);
      return false;
    });
    const plan = await client.callTool({ name: "fleet_plan", arguments: { instruction: "buy HBAR every hour when it's cheap, max 2 USDC a day, for a week" } });
    const draftId = (plan.structuredContent as { draft: { draftId: string } }).draft.draftId;
    const launch = await client.callTool({ name: "fleet_launch", arguments: { draftId } });
    expect(launch.structuredContent).toMatchObject({ ok: false, error: { code: "confirmation-declined" } });
    expect(asked).toEqual(["type-exact"]);
    expect(f.opened).toEqual([]);
  });
});
