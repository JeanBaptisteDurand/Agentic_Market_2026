import { describe, expect, it } from "vitest";
import { createApiClient } from "../src/api/client.ts";
import { demoFleet, demoMachines } from "../src/api/demo.ts";

const answer = (status: number, body: unknown) => async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

describe("the API client", () => {
  it("returns the data when the answer fits its schema", async () => {
    const seen: string[] = [];
    const client = createApiClient({
      baseUrl: "https://site.test/",
      fetch: async (url) => {
        seen.push(url);
        return new Response(JSON.stringify(demoFleet), { status: 200 });
      },
    });
    const r = await client.fleet("0.0.7019100");
    expect(r.kind).toBe("ok");
    expect(seen).toEqual(["https://site.test/api/fleet?owner=0.0.7019100"]);
  });

  it("says not deployed, with what is missing", async () => {
    const client = createApiClient({ baseUrl: "", fetch: answer(503, { error: "not-deployed", message: "Not deployed yet.", missing: ["AgentVaultFactory"] }) });
    expect(await client.fleet("0.0.1")).toEqual({ kind: "not-deployed", message: "Not deployed yet.", missing: ["AgentVaultFactory"] });
  });

  it("maps warming up, not found and bad requests", async () => {
    expect((await createApiClient({ baseUrl: "", fetch: answer(503, { error: "warming-up", message: "starting" }) }).machines()).kind).toBe("pending");
    expect((await createApiClient({ baseUrl: "", fetch: answer(404, { error: "not-found", message: "no skill x" }) }).skill("x")).kind).toBe("not-found");
    expect(await createApiClient({ baseUrl: "", fetch: answer(400, { error: "bad-request", message: "owner must be a Hedera account id" }) }).fleet("x")).toEqual({
      kind: "failed",
      message: "owner must be a Hedera account id",
    });
  });

  it("refuses an answer that does not fit, rather than showing half of it", async () => {
    const broken = { ...demoMachines, machines: [{ ...demoMachines.machines[0], admissionLink: "https://hashscan.io/testnet/transaction/0.0.1@1796374800.000000001" }] };
    const r = await createApiClient({ baseUrl: "", fetch: answer(200, broken) }).machines();
    expect(r.kind).toBe("failed");
  });

  it("says when the indexer cannot be reached or answers without JSON", async () => {
    const down = createApiClient({
      baseUrl: "",
      fetch: async () => {
        throw new TypeError("network");
      },
    });
    expect((await down.health()).kind).toBe("failed");
    expect((await createApiClient({ baseUrl: "", fetch: answer(502, "<html>bad gateway</html>") }).health())).toEqual({ kind: "failed", message: "Our indexer answered HTTP 502 without JSON." });
  });
});
