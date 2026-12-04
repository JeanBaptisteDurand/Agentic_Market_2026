/**
 * Before the contracts are deployed, `deployments/hedera-testnet.json` does not exist: every reader
 * of the CLI says "not deployed yet" and signs or sends nothing.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { chainReadsFrom } from "../src/chain.ts";
import { envName, resolveConfig } from "../src/config.ts";
import { MachineRefusedError, verifyMachine } from "../src/machine.ts";
import { createFleetDeps } from "../src/mcp/fleet/index.ts";
import { createFleetTools } from "../src/mcp/fleet/tools.ts";
import { fakeFleet } from "../src/mcp/fleet/test/fakes.ts";
import { tempDir } from "./helpers.ts";

async function configWithoutDeployments() {
  const home = await tempDir();
  return resolveConfig({ env: { HOME: home, [envName("CONFIG_DIR")]: join(home, "cfg"), [envName("DEPLOYMENTS")]: join(home, "absent", "hedera-testnet.json") }, home });
}

describe("not deployed yet", () => {
  it("the config has no deployments and no contract address", async () => {
    const config = await configWithoutDeployments();
    expect(config.deployments).toBeNull();
    expect(config.contracts).toEqual({ enclaveRegistry: null, skillRegistry: null, receiptVotes: null });
  });

  it("the bridge and the skills refuse a machine with not-deployed, before any request to it", async () => {
    const config = await configWithoutDeployments();
    const requests: string[] = [];
    const reads = chainReadsFrom({
      rpc: { chainId: async () => 296 } as never,
      mirror: { getEvmAddress: async () => null },
      contracts: config.contracts,
      identityRegistry: config.identityRegistry,
    });
    const fetchFn = (async (url: string | URL | Request) => {
      requests.push(String(url));
      return new Response("{}", { status: 404 });
    }) as typeof globalThis.fetch;
    const error = await verifyMachine({ baseUrl: "https://gateway.example", role: "inference", knownKey: "0x1111111111111111111111111111111111111111", reads, fetch: fetchFn }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MachineRefusedError);
    expect((error as MachineRefusedError).code).toBe("not-deployed");
    expect((error as Error).message).toMatch(/not deployed yet/);
    expect(requests).toEqual([]);
  });

  it("the fleet's launch answers not-supported, saying not deployed yet, and signs nothing", async () => {
    const config = await configWithoutDeployments();
    const f = fakeFleet();
    const tools = createFleetTools({ ...f.deps, deployments: config.deployments });
    const plan = await tools.call("fleet_plan", { instruction: "buy HBAR every hour when it's cheap, max 2 USDC a day, for a week" });
    if (!plan.ok || !("draft" in plan)) throw new Error("plan failed");
    const out = await tools.call("fleet_launch", { draftId: plan.draft.draftId });
    expect(out).toMatchObject({ ok: false, error: { code: "not-supported", message: expect.stringMatching(/^Not deployed yet/) } });
    expect(f.confirmRequests).toEqual([]);
    expect(f.ops).toEqual([]);
  });

  it("the fleet context of the MCP server carries no deployments", async () => {
    const config = await configWithoutDeployments();
    const deps = createFleetDeps({
      configDir: config.configDir,
      apiBaseUrl: config.apiBaseUrl,
      fleetHostUrl: "https://fleet-host.example",
      jsonRpcUrls: config.jsonRpcUrls,
      mirrorNodeUrl: config.mirrorNodeUrl,
      confirm: async () => false,
      deployments: config.deployments,
    });
    expect(deps.deployments).toBeNull();
  });
});
