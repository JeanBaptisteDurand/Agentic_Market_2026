/**
 * The Sentinel (P1, fleet-api.md): an agent without a vault, found as the guardian of the vaults
 * it watches. Its row has `vault: null` and `watching`; the agents it paused show
 * `pausedBy: "sentinel"`. Built from what the fleet host and `fleet_launch` really write
 * (docs/ai/journal/2026-12-03-fleet.md): a certificate with the zero address as vault, signed by
 * the host; `setGuardian` on each watched vault; an orders topic the owner creates just before
 * the birth, without `set-rules`.
 */
import { keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { AgentDetailSchema, FleetResponseSchema, buildBirthCertificate, signBirthCertificate } from "@am/sdk";
import { ABIS } from "../src/events.ts";
import { start, type Started } from "./helpers.ts";
import { ID, KEYS, NOW, RULES_HASH, RULES_TEXT, VAULT_ADDRESS, ts } from "./world.ts";

const SENTINEL_KEY = privateKeyToAccount(keccak256(toBytes("sealcell indexer test: sentinel-1")));
const SENTINEL = SENTINEL_KEY.address.toLowerCase() as `0x${string}`;
const ZERO = "0x0000000000000000000000000000000000000000";
const vault = { id: ID.vault, address: VAULT_ADDRESS };
const S = { account: "0.0.7019601", journal: "0.0.7019602", orders: "0.0.7019603", decoy: "0.0.7019604", freeRules: "0.0.7019605" };
/** After the fixture's last vault event (the chain is append-only: the indexer reads on from where it stopped). */
const BORN_AT = NOW - 1100;

type Options = { host?: typeof KEYS.host; namedHost?: `0x${string}`; vault?: string; template?: string; guardian?: boolean; orderAcks?: Array<"pause" | "resume" | "stop">; /** `born.ordersTopic` (the fleet host writes it now). */ namedOrders?: string };

/** `fleet_launch` for a Sentinel watching dca-1, then its first turns. */
async function launchSentinel(s: Started, options: Options = {}) {
  const m = s.world.mirror;
  // Step 4: the owner creates the orders topic (no set-rules); an older topic of the owner is a decoy.
  m.addTopicCreation(S.decoy, ID.owner, ts(BORN_AT - 900));
  m.addTopicCreation(S.orders, ID.owner, ts(BORN_AT - 30));
  // Step 5: the host signs the certificate (vault = zero address).
  const signed = await signBirthCertificate(
    buildBirthCertificate({ agent: SENTINEL_KEY.address, owner: KEYS.owner.address, templateId: "sentinel", rulesHash: keccak256(toBytes("sentinel rules")), vault: (options.vault ?? ZERO) as `0x${string}`, bornAt: BORN_AT }),
    options.host ?? KEYS.host,
  );
  // `namedHost`: the certificate names another host than the key that signed it.
  const certificate = options.namedHost ? { ...signed, host: options.namedHost.toLowerCase() } : signed;
  // Step 6: its HBAR (a hollow account), then its journal, born first.
  m.addAccount(S.account, SENTINEL_KEY.address, ts(BORN_AT + 10), 2_500_000_000n);
  m.addTopicCreation(S.journal, S.account, ts(BORN_AT + 20));
  const j = (json: unknown, at: number) => m.addMessage(S.journal, json, ts(at), S.account);
  j({ v: 1, type: "born", name: "sentinel-1", template: options.template ?? "sentinel", aiModel: null, turnSeconds: 1800, certificate, erc8004AgentId: null, ...(options.namedOrders ? { ordersTopic: options.namedOrders } : {}) }, BORN_AT + 21);
  // Step 7: it becomes the guardian of dca-1's vault.
  if (options.guardian !== false) m.addEvent(vault, ABIS.AgentVault, "GuardianSet", { guardian: SENTINEL }, ts(BORN_AT + 40));
  // A heartbeat, then a real pause of dca-1's vault.
  j({ v: 1, type: "decision", turn: 1, decision: "watch", amount: null, tokenId: null, venue: null, reason: "Oracles agree within 0.4%.", aiModel: null, aiReceiptHash: null, data: { watching: "1" } }, NOW - 1000);
  j({ v: 1, type: "alert", cause: "oracle-gap", target: ID.agent, reason: "Supra and Chainlink differ by 8.0%.", test: false }, NOW - 600);
  m.addEvent(vault, ABIS.AgentVault, "PausedBy", { by: SENTINEL }, ts(NOW - 590));
  j({ v: 1, type: "action", op: "pause", txId: `${S.account}-${NOW - 595}-000000000`, amountIn: null, tokenIn: null, amountOut: null, tokenOut: null, venue: null, target: ID.agent }, NOW - 590);
  for (const [i, order] of (options.orderAcks ?? []).entries()) {
    m.addMessage(S.orders, { v: 1, type: order, ...(order === "stop" ? { zeroAllowances: false } : {}) }, ts(NOW - 300 + i * 10), ID.owner);
    j({ v: 1, type: "order-ack", orderType: order, orderSequence: i + 1 }, NOW - 299 + i * 10);
  }
}

async function fleet(s: Started) {
  await s.indexer.refresh();
  const r = await s.get(`/api/fleet?owner=${ID.owner}`);
  expect(r.status).toBe(200);
  return FleetResponseSchema.parse(r.json);
}

describe("the Sentinel", () => {
  it("is a row without a vault, watching dca-1, with its host, HBAR and orders topic; dca-1 shows it paused it", async () => {
    const s = await start();
    await launchSentinel(s);
    const body = await fleet(s);
    const sentinel = body.agents.find((a) => a.name === "sentinel-1")!;
    expect(sentinel).toMatchObject({
      template: "Sentinel",
      aiModel: null,
      state: "running",
      account: S.account,
      vault: null,
      journalTopic: S.journal,
      ordersTopic: S.orders,
      watching: ["dca-1"],
      host: { account: ID.host },
      budget: { tokens: [], aiSpentToday: null, topUpDailyCap: null, hbarBalance: "25.00" },
      lastAction: { text: `Paused the vault of ${ID.agent}` },
    });
    expect(sentinel.pausedBy).toBeUndefined();
    const dca = body.agents.find((a) => a.name === "dca-1")!;
    expect(dca).toMatchObject({ state: "paused", pausedBy: "sentinel" });

    const detail = AgentDetailSchema.parse((await s.get(`/api/agents/sentinel-1?owner=${ID.owner}`)).json);
    expect(detail).toMatchObject({ vault: null, rules: null, rulesHash: null, approvals: [], watching: ["dca-1"], links: { vault: null } });
    expect(detail.journal.map((r) => r.type)).toEqual(["action", "alert", "decision", "born"]);
  });

  it("follows the owner's orders it obeyed: paused, resumed, stopped", async () => {
    let s = await start();
    await launchSentinel(s, { orderAcks: ["pause"] });
    expect((await fleet(s)).agents.find((a) => a.name === "sentinel-1")).toMatchObject({ state: "paused", pausedBy: "owner" });
    s = await start();
    await launchSentinel(s, { orderAcks: ["pause", "resume"] });
    expect((await fleet(s)).agents.find((a) => a.name === "sentinel-1")?.state).toBe("running");
    s = await start();
    await launchSentinel(s, { orderAcks: ["stop"] });
    const stopped = (await fleet(s)).agents.find((a) => a.name === "sentinel-1")!;
    expect(stopped.state).toBe("stopped");
    expect(stopped.ordersTopic).toBe(S.orders);
  });

  it("goes offline after 2 silent turns", async () => {
    const s = await start();
    await launchSentinel(s);
    s.setNow(NOW + 2 * 1800 + 60);
    expect((await fleet(s)).agents.find((a) => a.name === "sentinel-1")?.state).toBe("offline");
  });

  it("is not served when its certificate names a vault, another template, or is signed by another key than it says", async () => {
    for (const options of [{ vault: VAULT_ADDRESS }, { template: "smart-dca-plus" }] satisfies Options[]) {
      const s = await start();
      await launchSentinel(s, options);
      expect((await fleet(s)).agents.map((a) => a.name)).toEqual(["dca-1"]);
    }
    // Signed by the key it names, but that key is not an admitted fleet host: not served, and its
    // orders topic is not searched (anyone can sign with a key of their own).
    let s = await start();
    await launchSentinel(s, { host: KEYS.creator });
    expect((await fleet(s)).agents.map((a) => a.name)).toEqual(["dca-1"]);
    expect(((await s.get("/api/health")).json as { issues: string[] }).issues).toContain(
      `the Sentinel ${S.account}: the host its certificate names is not a verified fleet host`,
    );
    // Names our admitted host but is signed by another key.
    s = await start();
    await launchSentinel(s, { host: KEYS.creator, namedHost: KEYS.host.address });
    expect((await fleet(s)).agents.map((a) => a.name)).toEqual(["dca-1"]);
    expect(((await s.get("/api/health")).json as { issues: string[] }).issues).toContain(
      `the Sentinel ${S.account}: its birth certificate is not signed by the host it names`,
    );
  });

  it("bounds the search of its orders topic: none for an unadmitted host, and a failed search is not redone until its journal changes", async () => {
    const reads = (s: Started) => s.world.mirror.requests.filter((u) => u.includes(`/topics/${S.orders}/`) || u.includes(`/topics/${S.decoy}/`)).length;
    let s = await start();
    await launchSentinel(s, { host: KEYS.creator });
    await s.indexer.refresh();
    await s.indexer.refresh();
    expect(reads(s)).toBe(0);

    // An admitted host, but an ack no candidate topic matches: searched once, then not again.
    s = await start();
    await launchSentinel(s);
    s.world.mirror.addMessage(S.journal, { v: 1, type: "order-ack", orderType: "stop", orderSequence: 9 }, ts(NOW - 100), S.account);
    await s.indexer.refresh();
    const first = reads(s);
    expect(first).toBeGreaterThan(0);
    await s.indexer.refresh();
    await s.indexer.refresh();
    expect(reads(s)).toBe(first);
    expect((await fleet(s)).agents.map((a) => a.name)).toEqual(["dca-1"]);
  });

  it("reads the orders topic its born names, without searching; a named vault orders topic is refused", async () => {
    // the decoy is older than the real one: a search would never take it, the born's name wins
    const s = await start();
    await launchSentinel(s, { namedOrders: S.decoy });
    const sentinel = (await fleet(s)).agents.find((a) => a.name === "sentinel-1")!;
    expect(sentinel.ordersTopic).toBe(S.decoy);
    expect(s.world.mirror.requests.some((u) => u.includes(`/topics/${S.orders}/`))).toBe(false);
    // a born naming dca-1's orders topic (already claimed by its vault): no orders topic, never a guess
    const t = await start();
    await launchSentinel(t, { namedOrders: ID.orders });
    expect((await fleet(t)).agents.find((a) => a.name === "sentinel-1")).toBeUndefined();
    expect(t.world.mirror.requests.some((u) => u.includes(`/topics/${S.orders}/`))).toBe(false);
  });

  it("refuses a named topic that no vault claimed but that starts with set-rules (a vault agent's), and never searches instead", async () => {
    const s = await start();
    // a topic of the owner, created after orders-dca-1, starting with set-rules: free (dca-1 keeps its own)
    s.world.mirror.addTopicCreation(S.freeRules, ID.owner, ts(BORN_AT - 60));
    s.world.mirror.addMessage(S.freeRules, { v: 1, type: "set-rules", rulesJson: RULES_TEXT, rulesHash: RULES_HASH }, ts(BORN_AT - 59), ID.owner);
    await launchSentinel(s, { namedOrders: S.freeRules });
    const body = await fleet(s);
    expect(body.agents.find((a) => a.name === "dca-1")?.ordersTopic).toBe(ID.orders);
    expect(body.agents.find((a) => a.name === "sentinel-1")).toBeUndefined();
    // the named topic was read (it is free, so the set-rules check refused it), and no candidate was searched
    expect(s.world.mirror.requests.some((u) => u.includes(`/topics/${S.freeRules}/messages`))).toBe(true);
    expect(s.world.mirror.requests.some((u) => u.includes(`/topics/${S.orders}/`) || u.includes(`/topics/${S.decoy}/`))).toBe(false);
  });

  it("disappears once no vault names it guardian; a non-guardian's pause is not called the Sentinel's", async () => {
    const s = await start();
    await launchSentinel(s, { guardian: false });
    const body = await fleet(s);
    expect(body.agents.map((a) => a.name)).toEqual(["dca-1"]);
    expect(body.agents[0]).toMatchObject({ state: "paused" });
    expect(body.agents[0]?.pausedBy).toBeUndefined();
  });
});
