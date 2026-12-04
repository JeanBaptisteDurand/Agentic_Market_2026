/**
 * The threshold order and the green light in the indexer (recipes2 journal, requests 1 and 2):
 * the orders topic the `born` names is read instead of guessed, the host's final `stop` decision
 * shows the agent as Stopped, and the template catalog says the spec's sentences.
 */
import { describe, expect, it } from "vitest";
import { AgentDetailSchema, FleetResponseSchema, TemplatesResponseSchema } from "@am/sdk";
import { TEMPLATE_CATALOG } from "../src/templates.ts";
import { buildTemplates } from "../src/views/fleet.ts";
import { start, type Started } from "./helpers.ts";
import { ID, NOW, RULES_HASH, RULES_TEXT, ts } from "./world.ts";

const SECOND_ORDERS = "0.0.7019590";

async function fleet(s: Started) {
  await s.indexer.refresh();
  return FleetResponseSchema.parse((await s.get(`/api/fleet?owner=${ID.owner}`)).json);
}

describe("the orders topic the born names", () => {
  it("is read as named, even when another valid orders topic of the owner comes first", async () => {
    const s = await start({
      prepare: (w) => {
        // a second topic starting with this vault's set-rules, created after orders-dca-1: a search would take the first
        w.mirror.addTopicCreation(SECOND_ORDERS, ID.owner, ts(1796338900));
        w.mirror.addMessage(SECOND_ORDERS, { v: 1, type: "set-rules", rulesJson: RULES_TEXT, rulesHash: RULES_HASH }, ts(1796338901), ID.owner);
        w.mirror.editMessage(ID.journal, 1, (born) => ({ ...born, ordersTopic: SECOND_ORDERS }));
      },
    });
    const agent = (await fleet(s)).agents.find((a) => a.name === "dca-1")!;
    expect(agent.ordersTopic).toBe(SECOND_ORDERS);
  });

  it("is never replaced by a guess: a named topic that is not this vault's orders leaves the agent unlisted", async () => {
    const s = await start({ prepare: (w) => w.mirror.editMessage(ID.journal, 1, (born) => ({ ...born, ordersTopic: ID.otherOwnerTopic })) });
    expect((await fleet(s)).agents.map((a) => a.name)).not.toContain("dca-1");
    expect(s.indexer.snapshot?.issues.some((i) => i.includes("its orders topic is not found yet"))).toBe(true);
  });

  it("an older born without the field: the search still finds it", async () => {
    const s = await start();
    expect((await fleet(s)).agents.find((a) => a.name === "dca-1")!.ordersTopic).toBe(ID.orders);
  });
});

describe("the host's final stop decision", () => {
  it("shows the agent as Stopped since that decision, not offline after its silence", async () => {
    const s = await start();
    s.world.mirror.addMessage(
      ID.journal,
      { v: 1, type: "decision", turn: 35, decision: "stop", amount: null, tokenId: null, venue: null, reason: "Order filled once: closed.", aiModel: null, aiReceiptHash: null, data: {} },
      ts(NOW - 20),
      ID.agent,
    );
    s.setNow(NOW + 5 * 3600);
    const agent = (await fleet(s)).agents.find((a) => a.name === "dca-1")!;
    expect(agent).toMatchObject({ state: "stopped", stateSince: new Date((NOW - 20) * 1000).toISOString(), nextTurn: null });
    expect(agent.alerts.map((a) => a.kind)).not.toContain("silent");
    const detail = AgentDetailSchema.parse((await s.get(`/api/agents/dca-1?owner=${ID.owner}`)).json);
    expect(detail.state).toBe("stopped");
  });

  it("a stop already given by the vault keeps the vault's time", async () => {
    const s = await start();
    s.world.mirror.addMessage(
      ID.journal,
      { v: 1, type: "decision", turn: 35, decision: "stop", amount: null, tokenId: null, venue: null, reason: "Stopped: the rules have ended", aiModel: null, aiReceiptHash: null, data: {} },
      ts(1796947300),
      ID.agent,
    );
    s.setNow(1796947400); // after the vault's endsAt (1796947200)
    const agent = (await fleet(s)).agents.find((a) => a.name === "dca-1")!;
    expect(agent).toMatchObject({ state: "stopped", stateSince: new Date(1796947200 * 1000).toISOString() });
  });
});

describe("the template catalog", () => {
  it("says the spec's threshold order sentence, and a green light sentence that plans", () => {
    expect(TEMPLATE_CATALOG["threshold-order"]).toMatchObject({
      sentence: "Buy 1 USDC of HBAR if it drops 1 % below now, until Sunday",
      paysFor: "only the swap it makes, once",
      protections: ["two oracles must agree", "one execution, then it stops", "vault caps per token and per day"],
    });
    expect(TEMPLATE_CATALOG["green-light"]!.sentence).toBe("Buy 1.5 USDC of HBAR if it drops 1 % below now, until Sunday. Above 1 USDC, ask me first.");
  });

  it("lists the green light only for a threshold order whose rules have a soft limit, pointing to it, with no price of its own", async () => {
    const s = await start();
    const row = FleetResponseSchema.parse((await s.get(`/api/fleet?owner=${ID.owner}`)).json).agents[0]!;
    const detail = AgentDetailSchema.parse((await s.get(`/api/agents/dca-1?owner=${ID.owner}`)).json);
    const input = { updatedAt: "2026-12-05T08:21:30Z", siteUrl: "https://site.test", gatewayRows: [] };
    const plain = buildTemplates(input, [{ owner: ID.owner, row, detail, templateId: "threshold-order", ran: true }]);
    expect(plain.templates.map((t) => t.id)).toEqual(["threshold-order"]);
    // the same agent with a soft limit of 1 USDC on SaucerSwap USDC
    const rules = detail.rules!;
    const limited = { ...detail, rules: { ...rules, tokens: rules.tokens.map((t, i) => (i === 0 ? { ...t, softLimit: 1_000_000 } : t)) } };
    const both = TemplatesResponseSchema.parse(buildTemplates(input, [{ owner: ID.owner, row, detail: limited, templateId: "threshold-order", ran: true }]));
    expect(both.templates.map((t) => t.id)).toEqual(["threshold-order", "green-light"]);
    expect(both.templates[1]).toMatchObject({
      name: "Green light",
      sentence: TEMPLATE_CATALOG["green-light"]!.sentence,
      pricePerAction: null,
      liveAgentUrl: "https://site.test/agents/dca-1?owner=0.0.7019100",
    });
    // a Smart DCA+ with a soft limit never ran the green light's example (a threshold order): not listed
    const dca = buildTemplates(input, [{ owner: ID.owner, row, detail: limited, templateId: "smart-dca-plus", ran: true }]);
    expect(dca.templates.map((t) => t.id)).toEqual(["smart-dca-plus"]);
    // not ran end to end: not listed
    expect(buildTemplates(input, [{ owner: ID.owner, row, detail: limited, templateId: "threshold-order", ran: false }]).templates).toEqual([]);
  });
});
