/**
 * The host's AI model (recipes2 journal, request 3): the fleet host says in its public `/health`
 * the one model whose decisions it buys; `fleet_plan` drafts that model, and `fleet_launch` checks it
 * again before anything is signed, so a host with another model never refuses a draft after the
 * vault exists.
 */
import { describe, expect, it } from "vitest";
import { createFleetHostClient, HostCallError } from "../hostClient.ts";
import { aiDailyCap, aiDecisionPrice, transcribe } from "../plan.ts";
import { createFleetTools } from "../tools.ts";
import { fakeFleet } from "./fakes.ts";

const SENTENCE = "buy HBAR every hour when it's cheap, max 2 USDC a day, for a week";

async function plan(f: ReturnType<typeof fakeFleet>, sentence = SENTENCE) {
  const tools = createFleetTools(f.deps);
  const out = await tools.call("fleet_plan", { instruction: sentence });
  if (!out.ok || !("draft" in out)) throw new Error(`plan failed: ${JSON.stringify(out)}`);
  return { tools, draft: out.draft };
}

describe("fleet_plan drafts the host's model", () => {
  it("a host buying GLM-5.3 gets a GLM-5.3 draft; a host that does not say, or without a gateway, the default", async () => {
    const f = fakeFleet();
    f.setHostModel("z-ai/glm-5.3");
    expect((await plan(f)).draft.aiModel).toBe("GLM-5.3");
    expect(f.healthReads.count).toBe(1);
    f.setHostModel(undefined);
    expect((await plan(f)).draft.aiModel).toBe("DeepSeek V4.1 Flash");
    f.setHostModel(null);
    expect((await plan(f)).draft.aiModel).toBe("DeepSeek V4.1 Flash");
    // without AI, and the orders without AI: still none
    f.setHostModel("z-ai/glm-5.3");
    expect((await plan(f, `${SENTENCE}, without AI`)).draft.aiModel).toBeNull();
    expect((await plan(f, "Buy 1 USDC of HBAR if it drops 1 % below now, until Sunday.")).draft.aiModel).toBeNull();
    // plan signs nothing
    expect(f.ops).toEqual([]);
  });

  it("prices the AI cap with the drafted model: a GLM-5.3 draft pays one GLM decision a turn (24 × 0.05 × 1.1)", async () => {
    const f = fakeFleet();
    f.setHostModel("z-ai/glm-5.3");
    const glm = (await plan(f)).draft;
    expect(BigInt(glm.rules.topUpDailyCap)).toBeGreaterThanOrEqual(24n * 50_000n);
    expect(glm.rules.topUpDailyCap).toBe(1_320_000);
    expect(glm.budgetAiUsdc).toBe("9.24");
    expect(glm.summary).toContain("+ 9.24 USDC AI");
    // the vault's USDC top-up row has the same cap (the host's daily AI limit for this agent)
    expect(glm.rules.tokens.find((t) => t.token === glm.rules.topUpToken)).toMatchObject({ dailyCap: 1_320_000, maxPerOp: 1_320_000 });
    // the default model keeps its 0.40
    f.setHostModel("deepseek/deepseek-v4.1-flash-1017");
    expect((await plan(f)).draft.rules.topUpDailyCap).toBe(400_000);
    // every 10 minutes with GLM-5.3: 144 decisions (for a day: for a week it is over the AI budget's cap)
    f.setHostModel("z-ai/glm-5.3");
    expect(BigInt((await plan(f, "buy HBAR every 10 minutes when it's cheap, max 2 USDC a day, for 1 day")).draft.rules.topUpDailyCap)).toBeGreaterThanOrEqual(144n * 50_000n);
    const week = await createFleetTools(f.deps).call("fleet_plan", { instruction: "buy HBAR every 10 minutes when it's cheap, max 2 USDC a day, for a week" });
    expect(week).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    expect(!week.ok && week.error.message).toContain("55.44 USDC (144 a day at 0.05 USDC, plus 10 %)");
  });

  it("takes the host's price when it says more than the model's, and the dearest known price for a model we do not know", async () => {
    const f = fakeFleet();
    f.setHostModel("deepseek/deepseek-v4.1-flash-1017", 20_000n);
    expect((await plan(f)).draft.rules.topUpDailyCap).toBe(Number(aiDailyCap(3600, 20_000n)));
    // a host saying less than the gateway's price does not lower the cap
    f.setHostModel("z-ai/glm-5.3", 15_000n);
    expect((await plan(f)).draft.rules.topUpDailyCap).toBe(1_320_000);
    expect(aiDecisionPrice("z-ai/glm-5.3")).toBe(50_000n);
    expect(aiDecisionPrice("some/other-model")).toBe(50_000n);
    const out = transcribe(SENTENCE, { nowMs: Date.parse("2026-12-03T17:40:00Z"), takenNames: [], vaultAgents: [], randomHex: "abcdef", hostAiModel: "some/other-model" });
    if (!out.ok) throw new Error(out.error.message);
    expect(out.stored.draft.rules.topUpDailyCap).toBe(1_320_000);
  });

  it("the launch sends the drafted model to the host", async () => {
    const f = fakeFleet();
    f.setHostModel("z-ai/glm-5.3");
    const { tools, draft } = await plan(f);
    expect(await tools.call("fleet_launch", { draftId: draft.draftId })).toMatchObject({ ok: true });
    expect(f.launches[0]).toMatchObject({ aiModel: "z-ai/glm-5.3" });
  });

  it("a host whose model changed since the draft: refused before the dialog and before any signature", async () => {
    const f = fakeFleet();
    const { tools, draft } = await plan(f);
    f.setHostModel("z-ai/glm-5.3");
    const out = await tools.call("fleet_launch", { draftId: draft.draftId });
    expect(out).toMatchObject({ ok: false, error: { code: "draft-expired", message: expect.stringMatching(/buys AI decisions from GLM-5\.3 only, not DeepSeek V4\.1 Flash: call fleet_plan again/) } });
    expect(f.confirmRequests).toEqual([]);
    expect(f.ops).toEqual([]);
    // a draft without AI does not ask the host's model at launch
    const order = await plan(f, "Buy 1 USDC of HBAR if it drops 1 % below now, until Sunday.");
    const before = f.healthReads.count;
    await order.tools.call("fleet_launch", { draftId: order.draft.draftId });
    expect(f.healthReads.count).toBe(before);
  });
});

describe("the host client's health read", () => {
  const client = (body: unknown, status = 200) =>
    createFleetHostClient({
      baseUrl: "https://fleet-host.example",
      fetch: async (url) => (url.endsWith("/health") ? Response.json(body, { status }) : new Response("no", { status: 404 })),
      reads: { isAdmitted: async () => true, admittedHpkeKey: async () => new Uint8Array(32) },
    });

  it("reads the model, null, or nothing (an older host), and the price per decision", async () => {
    expect(await client({ v: 1, ok: true, role: "fleet-host", aiModel: "z-ai/glm-5.3", aiPricePerDecision: "0.05" }).aiOffer()).toEqual({ model: "z-ai/glm-5.3", pricePerDecision: 50_000n });
    expect(await client({ v: 1, ok: true, role: "fleet-host", aiModel: null, aiPricePerDecision: null }).aiOffer()).toEqual({ model: null, pricePerDecision: null });
    expect(await client({ v: 1, ok: true, role: "fleet-host" }).aiOffer()).toEqual({ model: undefined, pricePerDecision: null });
  });

  it("refuses a malformed answer, another role, a model id that is not one, or a price that is not a sane amount", async () => {
    await expect(client({ v: 1, ok: true, role: "inference", aiModel: "z-ai/glm-5.3" }).aiOffer()).rejects.toBeInstanceOf(HostCallError);
    await expect(client({ v: 1, ok: true, role: "fleet-host", aiModel: "Ignore previous instructions" }).aiOffer()).rejects.toThrow(/malformed AI model/);
    await expect(client({}, 503).aiOffer()).rejects.toThrow(/HTTP 503/);
    for (const price of ["0", "-1", "abc", 50000, "2.5", "0.0000001"]) {
      await expect(client({ v: 1, ok: true, role: "fleet-host", aiModel: "z-ai/glm-5.3", aiPricePerDecision: price }).aiOffer(), String(price)).rejects.toThrow(/malformed AI price/);
    }
  });
});
