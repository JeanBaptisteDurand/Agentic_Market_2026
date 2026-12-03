import { keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { buildBirthCertificate, signBirthCertificate, templateHash, toLongZeroAddress } from "@am/sdk";
import { AgentDetailSchema, FleetResponseSchema, TemplatesResponseSchema, agentGroup } from "@am/sdk";
import { ABIS } from "../src/events.ts";
import { OwnersResponseSchema } from "../src/schemas.ts";
import { hashscanLinksOk, start, strings, type Started } from "./helpers.ts";
import { ID, KEYS, NOW, RULES_HASH, RULES_TEXT, VAULT_ADDRESS, ts } from "./world.ts";

const vault = { id: ID.vault, address: VAULT_ADDRESS };

describe("GET /api/fleet (docs/contracts/fleet-api.md)", () => {
  it("answers the exact format the panel reads, validated by the sdk schema", async () => {
    const s = await start();
    const r = await s.get(`/api/fleet?owner=${ID.owner}`);
    expect(r.status).toBe(200);
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    const fleet = FleetResponseSchema.parse(r.json);
    expect(fleet).toMatchObject({ source: "indexer", owner: ID.owner, updatedAt: "2026-12-05T08:21:30Z" });
    expect(fleet.agents).toHaveLength(1);
    const agent = fleet.agents[0]!;
    expect(agent).toMatchObject({
      name: "dca-1",
      template: "Smart DCA+",
      aiModel: "DeepSeek V4.1 Flash",
      state: "running",
      account: ID.agent,
      vault: ID.vault,
      journalTopic: ID.journal,
      ordersTopic: ID.orders,
      erc8004AgentId: "212",
      policyHash: RULES_HASH,
      isStopped: false,
      alerts: [],
      nextTurn: "2026-12-05T09:00:12.000Z",
    });
    expect(agent.host).toMatchObject({ account: ID.host, expiresAt: "2026-12-12T09:03:20.000Z" });
    expect(agent.lastAction).toEqual({
      text: "Bought 9.97 HBAR for 0.50 USDC on V2",
      at: "2026-12-05T08:00:12.000Z",
      link: "https://hashscan.io/testnet/transaction/0.0.7019501-1796457605-000000000",
    });
    expect(hashscanLinksOk(r.json)).toEqual({ ok: true, bad: [] });
  });

  it("reads the budget from the vault's events and the owner's allowances (amounts in token units)", async () => {
    const s = await start();
    const agent = FleetResponseSchema.parse((await s.get(`/api/fleet?owner=${ID.owner}`)).json).agents[0]!;
    expect(agent.budget).toEqual({
      tokens: [
        // The swap 25 h ago is outside the vault's 24 h window: only today's 0.50 counts.
        { tokenId: "0.0.5449", symbol: "USDC", spentToday: "0.50", dailyCap: "2.00", maxPerOperation: "0.50", allowanceLeft: "13.50" },
        { tokenId: "0.0.429274", symbol: "USDC", spentToday: "0.09", dailyCap: "0.40", maxPerOperation: "0.40", allowanceLeft: "2.71" },
      ],
      aiSpentToday: "0.09",
      topUpDailyCap: "0.40",
      hbarBalance: "24.12",
    });
  });

  it("answers an empty fleet for an owner without agents (the panel's No agent state)", async () => {
    const s = await start();
    const r = await s.get("/api/fleet?owner=0.0.42");
    expect(r.status).toBe(200);
    expect(FleetResponseSchema.parse(r.json)).toMatchObject({ owner: "0.0.42", agents: [] });
  });

  it("lists the owners that have agents", async () => {
    const s = await start();
    const owners = OwnersResponseSchema.parse((await s.get("/api/owners")).json);
    expect(owners.owners).toEqual([{ owner: ID.owner, agents: ["dca-1"] }]);
  });
});

describe("GET /api/agents/<name>?owner= (the agent page and the panel's detail)", () => {
  it("adds the rules, the journal, the refusals and the links, in the sdk format", async () => {
    const s = await start();
    const r = await s.get(`/api/agents/dca-1?owner=${ID.owner}`);
    expect(r.status).toBe(200);
    const detail = AgentDetailSchema.parse(r.json);
    expect(detail.rulesHash).toBe(RULES_HASH);
    expect(detail.rulesHash).toBe(detail.policyHash);
    expect(detail.rules).toMatchObject({ version: 1, template: "smart-dca-plus", topUpDailyCap: 400000, endsAt: 1796947200 });
    expect(detail.links).toEqual({
      vault: `https://hashscan.io/testnet/contract/${ID.vault}`,
      identity: "https://hashscan.io/testnet/contract/0.0.6400000",
      hostAdmission: "https://hashscan.io/testnet/transaction/1796375000.000000001",
      orders: `https://hashscan.io/testnet/topic/${ID.orders}`,
      journal: `https://hashscan.io/testnet/topic/${ID.journal}`,
    });
    expect(hashscanLinksOk(r.json)).toEqual({ ok: true, bad: [] });
  });

  it("shows the journal newest first, each AI decision with its model, the demo refusal marked test", async () => {
    const s = await start();
    const detail = AgentDetailSchema.parse((await s.get(`/api/agents/dca-1?owner=${ID.owner}`)).json);
    expect(detail.journal.map((j) => j.decision)).toEqual([
      "Bought 9.97 HBAR for 0.50 USDC on V2",
      "Buy 0.50 USDC of HBAR on V2",
      "Refused by vault: 200 > daily cap",
      "Skip this turn",
      "Born: Smart DCA+",
    ]);
    expect(detail.journal[1]).toMatchObject({
      aiModel: "DeepSeek V4.1 Flash",
      reason: "Price 3.1% below its 7-day average, oracles agree within 0.4%; V2 gives 7% more HBAR than V1.",
      type: "decision",
    });
    expect(detail.journal[0]).toMatchObject({ aiModel: null, reason: null, type: "action" });
    expect(detail.journal[2]).toMatchObject({ isRefusal: true, isTest: true });
    expect(detail.refusals).toEqual([
      {
        at: "2026-12-05T06:26:50.000Z",
        text: "Refused by vault: 200 > daily cap",
        link: "https://hashscan.io/testnet/transaction/0.0.7019501-1796452000-000000000",
        isTest: true,
        refusedBy: "vault",
      },
    ]);
    // A test refusal is not an alert.
    expect(detail.alerts).toEqual([]);
  });

  it("never serves a journal message whose reason is unsafe (it is skipped, not shown)", async () => {
    const s = await start();
    const r = await s.get(`/api/agents/dca-1?owner=${ID.owner}`);
    expect(r.text.toLowerCase()).not.toContain("ignore previous");
    expect(r.text.toLowerCase()).not.toContain("curl");
    expect(s.indexer.snapshot?.issues.some((i) => i.includes("journal message(s) not in the journal format"))).toBe(true);
  });

  it("validates the name and the owner, and says when there is no such agent", async () => {
    const s = await start();
    expect((await s.get(`/api/agents/dca-2?owner=${ID.owner}`)).status).toBe(404);
    expect((await s.get("/api/agents/dca-1?owner=0.0.42")).status).toBe(404);
    expect((await s.get("/api/agents/dca-1")).status).toBe(400);
    expect((await s.get("/api/agents/DCA_1?owner=0.0.7019100")).status).toBe(400);
  });
});

describe("the 7 states, from public data (spec S7 § 5)", () => {
  it("pauses when the vault says so, and names who paused it", async () => {
    const s = await start();
    s.world.mirror.addEvent(vault, ABIS.AgentVault, "PausedBy", { by: KEYS.owner.address }, ts(NOW - 60));
    await s.indexer.refresh();
    const agent = FleetResponseSchema.parse((await s.get(`/api/fleet?owner=${ID.owner}`)).json).agents[0]!;
    expect(agent).toMatchObject({ state: "paused", pausedBy: "owner", stateSince: "2026-12-05T08:20:30.000Z", nextTurn: null });
  });

  it("stops when the vault is killed", async () => {
    const s = await start();
    s.world.mirror.addEvent(vault, ABIS.AgentVault, "Killed", { by: KEYS.owner.address }, ts(NOW - 30));
    await s.indexer.refresh();
    const agent = FleetResponseSchema.parse((await s.get(`/api/fleet?owner=${ID.owner}`)).json).agents[0]!;
    expect(agent).toMatchObject({ state: "stopped", isStopped: true, stateSince: "2026-12-05T08:21:00.000Z" });
  });

  it("goes offline after 2 silent turns while the vault is active", async () => {
    const s = await start();
    s.setNow(NOW + 3 * 3600);
    await s.indexer.refresh();
    const agent = FleetResponseSchema.parse((await s.get(`/api/fleet?owner=${ID.owner}`)).json).agents[0]!;
    expect(agent.state).toBe("offline");
    expect(agent.alerts.map((a) => a.kind)).toEqual(["silent"]);
  });

  it("shows an error with its alert when the agent has less than 5 HBAR", async () => {
    const s = await start();
    s.world.mirror.setBalance(ID.agent, 310_000_000n);
    s.setNow(NOW + 4 * 8); // a few refreshes later: balances are read every 4th refresh
    for (let i = 0; i < 4; i++) await s.indexer.refresh();
    const agent = FleetResponseSchema.parse((await s.get(`/api/fleet?owner=${ID.owner}`)).json).agents[0]!;
    expect(agent.state).toBe("error");
    expect(agent.alerts).toEqual([{ kind: "low-hbar", text: "3.10 HBAR left" }]);
    expect(agent.budget?.hbarBalance).toBe("3.10");
  });

  it("puts an unwanted refusal in the alerts (to check), with its link", async () => {
    const s = await start();
    s.world.mirror.addMessage(
      ID.journal,
      { v: 1, type: "refusal", op: "pay", txId: `${ID.agent}-${NOW - 100}-000000000`, refusedBy: "vault", reason: "refused by vault: recipient not allowed", test: false, amount: "15000", tokenId: "0.0.429274" },
      ts(NOW - 90),
      ID.agent,
    );
    await s.indexer.refresh();
    const agent = FleetResponseSchema.parse((await s.get(`/api/fleet?owner=${ID.owner}`)).json).agents[0]!;
    expect(agent.lastAction).toMatchObject({ text: "Refused by vault: recipient not allowed", isRefusal: true });
    expect(agent.lastAction?.isTest).toBeUndefined();
    expect(agent.alerts).toEqual([
      {
        kind: "refusal",
        text: "Refused by vault: recipient not allowed",
        at: "2026-12-05T08:20:00.000Z",
        link: `https://hashscan.io/testnet/transaction/${ID.agent}-${NOW - 100}-000000000`,
      },
    ]);
    // Still running, but "to check": the sdk's group rule puts it first in the panel.
    expect(agent.state).toBe("running");
    expect(agentGroup(agent.state, agent.alerts)).toBe("to-check");
  });
});

/** A second agent of the demo owner, `dca-2`, in its own vault; its journal may start with something else than `born`. */
async function addSecondAgent(s: Started, options: { junkFirst: boolean; signer?: ReturnType<typeof privateKeyToAccount> }): Promise<void> {
  const m = s.world.mirror;
  const agentKey = privateKeyToAccount(keccak256(toBytes("sealcell indexer test: dca-2")));
  const vault2 = { id: "0.0.7019610", address: "0x2222222222222222222222222222222222222222" };
  const created = NOW - 5000;
  m.addContract(vault2.id, vault2.address);
  m.addAccount("0.0.7019611", agentKey.address, ts(created + 50), 2_000_000_000n);
  m.addEvent({ id: ID.factory, address: toLongZeroAddress(ID.factory) }, ABIS.AgentVaultFactory, "VaultCreated", { owner: KEYS.owner.address, vault: vault2.address, rulesHash: RULES_HASH }, ts(created));
  m.addEvent(vault2, ABIS.AgentVault, "RulesHashSet", { rulesHash: RULES_HASH }, ts(created));
  const bornAt = created + 100;
  m.addEvent(vault2, ABIS.AgentVault, "AgentRegistered", { agent: agentKey.address, host: KEYS.host.address, templateHash: templateHash("smart-dca-plus"), rulesHash: RULES_HASH, bornAt: BigInt(bornAt) }, ts(created + 400));
  m.addTopicCreation("0.0.7019612", ID.owner, ts(created + 20));
  m.addMessage("0.0.7019612", { v: 1, type: "set-rules", rulesJson: RULES_TEXT, rulesHash: RULES_HASH }, ts(created + 21), ID.owner);
  m.addTopicCreation("0.0.7019613", "0.0.7019611", ts(created + 200));
  const certificate = await signBirthCertificate(
    buildBirthCertificate({ agent: agentKey.address, owner: KEYS.owner.address, templateId: "smart-dca-plus", rulesHash: RULES_HASH, vault: vault2.address, bornAt }),
    options.signer ?? KEYS.host,
  );
  if (options.junkFirst) m.addMessage("0.0.7019613", { v: 1, type: "decision", hello: "not a journal message" }, ts(created + 250), "0.0.7019611");
  m.addMessage("0.0.7019613", { v: 1, type: "born", name: "dca-2", template: "smart-dca-plus", aiModel: null, turnSeconds: 3600, certificate, erc8004AgentId: null }, ts(created + 300), "0.0.7019611");
  m.addMessage("0.0.7019613", { v: 1, type: "decision", turn: 1, decision: "skip", amount: null, tokenId: null, venue: null, reason: "Price above its average.", aiModel: null, aiReceiptHash: null, data: {} }, ts(NOW - 60), "0.0.7019611");
}

describe("the birth certificate (the journal must start with a verified born)", () => {
  it("serves a second agent whose journal starts with its born message", async () => {
    const s = await start();
    await addSecondAgent(s, { junkFirst: false });
    await s.indexer.refresh();
    const fleet = FleetResponseSchema.parse((await s.get(`/api/fleet?owner=${ID.owner}`)).json);
    expect(fleet.agents.map((a) => a.name).sort()).toEqual(["dca-1", "dca-2"]);
  });

  it("skips an agent whose first journal message is not a valid born, even with a born later", async () => {
    const s = await start();
    await addSecondAgent(s, { junkFirst: true });
    await s.indexer.refresh();
    const fleet = FleetResponseSchema.parse((await s.get(`/api/fleet?owner=${ID.owner}`)).json);
    expect(fleet.agents.map((a) => a.name)).toEqual(["dca-1"]);
    expect(s.indexer.snapshot?.issues.some((i) => i.includes("does not start with a valid born message"))).toBe(true);
  });

  it("skips an agent whose certificate another key signed", async () => {
    const s = await start();
    await addSecondAgent(s, { junkFirst: false, signer: KEYS.creator });
    await s.indexer.refresh();
    const fleet = FleetResponseSchema.parse((await s.get(`/api/fleet?owner=${ID.owner}`)).json);
    expect(fleet.agents.map((a) => a.name)).toEqual(["dca-1"]);
    expect(s.indexer.snapshot?.issues.some((i) => i.includes("not signed by its registered host"))).toBe(true);
  });
});

describe("the host (only a verified host is shown as the agent's)", () => {
  it("drops a revoked host and says so in an alert, never as verified", async () => {
    const s = await start();
    const registry = { id: ID.registry, address: toLongZeroAddress(ID.registry) };
    s.world.mirror.addEvent(registry, ABIS.EnclaveRegistry, "EnclaveRevoked", { key: KEYS.host.address, by: KEYS.platform.address }, ts(NOW - 120));
    await s.indexer.refresh();
    const agent = FleetResponseSchema.parse((await s.get(`/api/fleet?owner=${ID.owner}`)).json).agents[0]!;
    expect(agent.host).toBeNull();
    expect(agent.state).toBe("error");
    expect(agent.alerts[0]).toMatchObject({ kind: "other", text: "Its host's admission is revoked" });
    expect(agentGroup(agent.state, agent.alerts)).toBe("to-check");
    const detail = AgentDetailSchema.parse((await s.get(`/api/agents/dca-1?owner=${ID.owner}`)).json);
    expect(detail.host).toBeNull();
    expect(detail.links.hostAdmission).toBeNull();
  });

  it("drops an expired host", async () => {
    const s = await start();
    s.setNow(1797066200 + 60); // after the host's admission ends (and the vault's end: the agent is stopped)
    await s.indexer.refresh();
    const agent = FleetResponseSchema.parse((await s.get(`/api/fleet?owner=${ID.owner}`)).json).agents[0]!;
    expect(agent.state).toBe("stopped");
    expect(agent.host).toBeNull();
    expect(agent.alerts.some((a) => a.kind === "other" && a.text === "Its host's admission is expired")).toBe(true);
    expect(agent.alerts.some((a) => a.kind === "host-expiring")).toBe(false);
  });
});

describe("incremental reads", () => {
  it("adds a new journal message on the next refresh, once", async () => {
    const s = await start();
    s.world.mirror.addMessage(ID.journal, { v: 1, type: "decision", turn: 35, decision: "skip", amount: null, tokenId: null, venue: null, reason: "Price above its average.", aiModel: "deepseek/deepseek-v4.1-flash-1017", aiReceiptHash: null, data: {} }, ts(NOW - 5), ID.agent);
    await s.indexer.refresh();
    await s.indexer.refresh();
    const detail = AgentDetailSchema.parse((await s.get(`/api/agents/dca-1?owner=${ID.owner}`)).json);
    expect(detail.journal[0]).toMatchObject({ decision: "Skip this turn", sequence: 7 });
    expect(detail.journal.filter((j) => j.sequence === 7)).toHaveLength(1);
    expect(detail.lastAction?.text).toBe("Skip this turn");
  });

  it("reads only what is new from the mirror node", async () => {
    const s = await start();
    const before = s.world.mirror.requests.length;
    await s.indexer.refresh();
    const second = s.world.mirror.requests.slice(before);
    // The second refresh asks topics and logs from where it stopped.
    expect(second.filter((p) => p.includes(`/topics/${ID.journal}/messages`)).every((p) => p.includes("timestamp=gt:"))).toBe(true);
    expect(second.filter((p) => p.includes("/results/logs")).every((p) => p.includes("timestamp=gt:"))).toBe(true);
    // Lookups that do not change are not asked again.
    expect(second.some((p) => p.includes("transactiontype=CONSENSUSCREATETOPIC"))).toBe(false);
  });
});

describe("GET /api/templates", () => {
  it("lists only the templates that ran end to end, in the sdk format", async () => {
    const s = await start();
    const r = await s.get("/api/templates");
    const body = TemplatesResponseSchema.parse(r.json);
    expect(body.templates.map((t) => t.id)).toEqual(["smart-dca-plus"]);
    expect(body.templates[0]).toMatchObject({
      name: "Smart DCA+",
      sentence: "Launch an agent that buys HBAR every hour when it's cheap, max 2 USDC a day",
      pricePerAction: "0.015",
      aiModel: "DeepSeek V4.1 Flash",
      liveAgentUrl: "https://site.test/agents/dca-1?owner=0.0.7019100",
    });
    expect((r.json as { templates: Array<{ priceSource: string }> }).templates[0]!.priceSource).toBe("observed");
  });
});

describe("safety of the fleet answers", () => {
  it("holds no key-like text and only HashScan links without @", async () => {
    const s = await start();
    for (const path of [`/api/fleet?owner=${ID.owner}`, `/api/agents/dca-1?owner=${ID.owner}`, "/api/templates"]) {
      const r = await s.get(path);
      expect(hashscanLinksOk(r.json).ok, path).toBe(true);
      for (const text of strings(r.json)) {
        expect(text).not.toMatch(/PRIVATE/i);
        if (/^0x[0-9a-f]{64}$/.test(text)) expect([RULES_HASH]).toContain(text);
      }
    }
  });

  it("skips an agent whose birth certificate does not name its vault", async () => {
    const s = await start();
    // A second vault whose agent is the same key: its certificate names the first vault, so it is refused.
    const other = "0x1234567890abcdef1234567890abcdef12345678";
    s.world.mirror.addContract("0.0.7019600", other);
    s.world.mirror.addEvent({ id: ID.factory, address: toLongZeroAddress(ID.factory) }, ABIS.AgentVaultFactory, "VaultCreated", { owner: KEYS.owner.address, vault: other, rulesHash: RULES_HASH }, ts(NOW - 1000));
    s.world.mirror.addEvent({ id: "0.0.7019600", address: other }, ABIS.AgentVault, "AgentRegistered", { agent: KEYS.agent.address, host: KEYS.host.address, templateHash: RULES_HASH, rulesHash: RULES_HASH, bornAt: BigInt(NOW - 900) }, ts(NOW - 900));
    await s.indexer.refresh();
    const fleet = FleetResponseSchema.parse((await s.get(`/api/fleet?owner=${ID.owner}`)).json);
    expect(fleet.agents.map((a) => a.vault)).toEqual([ID.vault]);
    expect(s.indexer.snapshot?.issues.some((i) => i.includes("birth certificate names another agent, vault or owner"))).toBe(true);
  });
});
