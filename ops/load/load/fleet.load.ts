/**
 * The fleet host with 50 agents (docs/load.md § 4): 49 Smart DCA+ agents and one Sentinel, on the
 * fleet host's own in-memory Hedera (enclave/fleet-host/test/fakeHedera.ts) and an AI decision
 * double. Two runs:
 * - on the fake clock, 48 hours of turns: every agent turns once an hour, never missed nor
 *   doubled, and the host's memory stays flat;
 * - in real time, with Hedera-like latencies (mirror node, relay, HCS, transactions, the AI):
 *   all 49 turns fall due at once, then the Sentinel gets a TEST reading and an agent a stop
 *   order; how long until the guardian's pause and the stop.
 */
import { deriveHpkeKeyPair, rulesHash } from "@am/sdk";
import { agentKeyFromAccount, createFleetHost, type AgentKey, type AiDecider, type FleetHost, type HostKit } from "@am/fleet-host";
import { keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { DEPLOYMENTS, fakeHedera, OWNER_ACCOUNT, signedLaunch, type FakeHedera } from "../../../enclave/fleet-host/test/fakeHedera.ts";
import { collectGarbage, memory } from "../src/harness.ts";
import { LOAD, record } from "../src/report.ts";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const HBAR = 100_000_000n;
const AI_MODEL = "deepseek/deepseek-v4.1-flash-1017";
const DCA_AGENTS = 49;
const WATCHED = 16;
const hostAccount = privateKeyToAccount(keccak256(toBytes("load test: fleet host")));
const vaultOf = (i: number) => `0x${(0x7a000000 + i).toString(16).padStart(40, "7")}` as `0x${string}`;
const ordersOf = (i: number) => `0.0.${8_500_000 + i}`;

type Latency = { ethCall: number; mirror: number; hcs: number; evm: number; ai: number };
const NONE: Latency = { ethCall: 0, mirror: 0, hcs: 0, evm: 0, ai: 0 };

/** The host's edges, each answer delayed as on testnet (the fake answers at once otherwise). */
function slowed(world: FakeHedera, latency: Latency) {
  const wait = (ms: number) => (ms > 0 ? sleep(ms) : Promise.resolve());
  return {
    reads: {
      ...world.reads,
      ethCall: async (call: Parameters<FakeHedera["reads"]["ethCall"]>[0]) => (await wait(latency.ethCall), world.reads.ethCall(call)),
      readTopic: async (topic: string, after?: string) => (await wait(latency.mirror), world.reads.readTopic(topic, after)),
      account: async (id: string) => (await wait(latency.mirror), world.reads.account(id)),
    },
    hcs: {
      createTopic: async (...args: Parameters<FakeHedera["hcs"]["createTopic"]>) => (await wait(latency.hcs), world.hcs.createTopic(...args)),
      submit: async (...args: Parameters<FakeHedera["hcs"]["submit"]>) => (await wait(latency.hcs), world.hcs.submit(...args)),
    },
    evm: { send: async (...args: Parameters<FakeHedera["evm"]["send"]>) => (await wait(latency.evm), world.evm.send(...args)) },
  };
}

/** An AI decision double: after `latency.ai` ms, it agrees with the rule's proposal (no payment: the double charges nothing). */
function aiDouble(latency: Latency, stats: { calls: number }): AiDecider {
  return {
    model: AI_MODEL,
    pricePerDecision: 5_000n,
    async decide(request) {
      stats.calls++;
      if (latency.ai > 0) await sleep(latency.ai);
      return { ok: true, answer: { buy: true, amount: request.bounds.maxAmount, reason: "The rule's proposal holds." }, model: AI_MODEL, receiptHash: null, purchase: null };
    },
  };
}

async function fleet(latency: Latency) {
  const world = fakeHedera();
  world.admit(hostAccount.address, "fleet-host");
  const kit: HostKit = {
    identity: hostAccount,
    hpke: await deriveHpkeKeyPair(toBytes(keccak256(toBytes("load test: fleet host hpke")))),
    attestation: { document: async () => ({ v: 1, role: "fleet-host", address: hostAccount.address.toLowerCase() }) },
    version: "load",
  };
  const keys: AgentKey[] = Array.from({ length: DCA_AGENTS + 1 }, (_, i) => agentKeyFromAccount(privateKeyToAccount(keccak256(toBytes(`load test: agent ${i}`)))));
  const ai = { calls: 0 };
  const edges = slowed(world, latency);
  const host: FleetHost = createFleetHost({
    kit,
    reads: edges.reads,
    hcs: edges.hcs,
    evm: edges.evm,
    deployments: DEPLOYMENTS,
    ai: aiDouble(latency, ai),
    maxAgents: DCA_AGENTS + 1,
    // 50 births in a row on the fake clock: above the host's 20 a minute (red team), which guards public launches
    launchLimits: { inFlight: 4, perMinute: DCA_AGENTS + 1 },
    // signed launches as in production; one owner holds all 50 agents: this measures many agents in one host, not the per-owner cap
    launchAuth: { maxAgentsPerOwner: DCA_AGENTS + 1 },
    now: world.now,
    sleep: async () => world.advance(2),
    waitMs: { orders: 0, funding: 0 },
    createKey: () => keys.shift()!,
  });
  const signed = <T extends Record<string, unknown>>(body: T) => signedLaunch(body, hostAccount.address, Math.floor(world.now() / 1000));
  const names: string[] = [];
  const addresses: string[] = [];
  for (let i = 0; i < DCA_AGENTS; i++) {
    world.newVault(vaultOf(i), world.rules);
    world.publishOrder(ordersOf(i), { v: 1, type: "set-rules", rulesJson: world.rulesJson, rulesHash: rulesHash(world.rules) });
    const born = await host.launch(signed({ v: 1, name: `dca-${i}`, template: "smart-dca-plus", ownerAccount: OWNER_ACCOUNT, vault: vaultOf(i), vaultId: `0.0.${7_400_000 + i}`, ordersTopic: ordersOf(i), rulesJson: world.rulesJson, aiModel: AI_MODEL, turnSeconds: 3600 }));
    const address = born.agent.address.toLowerCase();
    world.fund(address, 25n * HBAR, `0.0.${7_500_000 + i}`);
    await host.activate(address);
    world.vaults.get(vaultOf(i))!.agent = address as `0x${string}`;
    names.push(`dca-${i}`);
    addresses.push(address);
  }
  // The Sentinel, launched last (as in the demo: after the agents it watches), guardian of 16 vaults.
  const watch = Array.from({ length: WATCHED }, (_, i) => ({ name: `dca-${i}`, account: `0.0.${7_500_000 + i}`, vault: vaultOf(i) }));
  const sentinelOrders = ordersOf(999);
  const born = await host.launch(signed({ v: 1, name: "sentinel-1", template: "sentinel", ownerAccount: OWNER_ACCOUNT, vault: null, ordersTopic: sentinelOrders, rulesJson: null, aiModel: null, turnSeconds: 1800, watch }));
  const sentinel = born.agent.address.toLowerCase() as `0x${string}`;
  for (let i = 0; i < WATCHED; i++) world.vaults.get(vaultOf(i))!.guardian = sentinel;
  world.fund(sentinel, 25n * HBAR, "0.0.7599999");
  await host.activate(sentinel);
  return { world, host, ai, names, addresses, sentinelOrders };
}

/** The `decision` journal lines of every agent: turn numbers per agent name. */
function turnsByAgent(host: FleetHost, world: FakeHedera): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const agent of host.list()) {
    const journal = agent.journalTopic;
    if (journal === null) continue;
    const turns: number[] = [];
    for (const m of world.topicMessages(journal)) {
      const json = JSON.parse(new TextDecoder().decode(m.bytes)) as { type?: string; turn?: number };
      if (json.type === "decision" && typeof json.turn === "number") turns.push(json.turn);
    }
    out.set(agent.name, turns);
  }
  return out;
}

describe.skipIf(!LOAD)("the fleet host with 50 agents", () => {
  it("48 hours on the fake clock: one turn an hour per agent, none missed or doubled, the host's memory flat", async () => {
    const { world, host, names } = await fleet(NONE);
    const HOURS = 48;
    collectGarbage();
    const before = memory();
    const t0 = performance.now();
    for (let minute = 0; minute < HOURS * 60; minute++) {
      world.advance(60);
      await host.tick();
    }
    const ms = performance.now() - t0;
    collectGarbage();
    const after = memory();
    const turns = turnsByAgent(host, world);
    const counts = names.map((n) => turns.get(n)?.length ?? 0);
    const bad = names.filter((n) => {
      const t = turns.get(n) ?? [];
      return t.length !== HOURS || t.some((v, i) => v !== i + 1);
    });
    // the world keeps every journal line (it is the chain); the host keeps bounded state per agent
    const journalLines = host.list().reduce((sum, a) => sum + (a.journalTopic ? world.topicMessages(a.journalTopic).length : 0), 0);
    record("fleet.fake-clock", { agents: names.length + 1, hours: HOURS, ticks: HOURS * 60, wallMs: Math.round(ms), turnsMin: Math.min(...counts), turnsMax: Math.max(...counts), bad, journalLines, before, after });
    expect(bad).toEqual([]);
    // bounded: the host keeps a few fields per agent, the world (in this process) every journal
    // line; 20 MB covers the ≈ 2 900 lines of 48 hours many times over (+3.2 MB measured)
    expect(after.heapUsedMb).toBeLessThan(before.heapUsedMb + 20);
  });

  it("in real time with testnet latencies: 49 turns due at once, then a TEST reading for the Sentinel and a stop order", async () => {
    // Testnet-like: a relay read 150 ms, a mirror node read 100 ms, an HCS message 400 ms, a transaction 1 s, an AI decision 2.5 s.
    const latency: Latency = { ethCall: 150, mirror: 100, hcs: 400, evm: 1_000, ai: 2_500 };
    const { world, host, names, sentinelOrders } = await fleet(latency);
    host.start(5_000);
    try {
      const t0 = performance.now();
      world.advance(3600); // every DCA agent's turn is due now
      await sleep(2_000);
      world.publishOrder(sentinelOrders, { v: 1, type: "test-sentinel", test: true, reading: { source: "supra", price: "0.0600", ageSeconds: 0 }, target: null });
      const lastOrders = ordersOf(DCA_AGENTS - 1);
      world.publishOrder(lastOrders, { v: 1, type: "stop", zeroAllowances: false });
      const orderedAt = performance.now();
      let pausedAt: number | null = null;
      let stoppedAt: number | null = null;
      let turnsDoneAt: number | null = null;
      const turnsAtStart = turnsByAgent(host, world);
      for (let k = 0; k < 900 && (pausedAt === null || stoppedAt === null || turnsDoneAt === null); k++) {
        await sleep(200);
        if (pausedAt === null && world.vaults.get(vaultOf(0))!.paused) pausedAt = performance.now();
        if (stoppedAt === null && host.list().find((a) => a.name === `dca-${DCA_AGENTS - 1}`)?.phase === "stopped") stoppedAt = performance.now();
        if (turnsDoneAt === null) {
          const turns = turnsByAgent(host, world);
          const done = names.slice(0, DCA_AGENTS - 1).every((n) => (turns.get(n)?.length ?? 0) > (turnsAtStart.get(n)?.length ?? 0));
          if (done) turnsDoneAt = performance.now();
        }
      }
      const result = {
        guardianPauseSeconds: pausedAt === null ? null : Math.round((pausedAt - orderedAt) / 100) / 10,
        stopSeconds: stoppedAt === null ? null : Math.round((stoppedAt - orderedAt) / 100) / 10,
        all48TurnsSeconds: turnsDoneAt === null ? null : Math.round((turnsDoneAt - t0) / 100) / 10,
        latency,
      };
      record("fleet.real-time", result);
      expect(result.guardianPauseSeconds).not.toBeNull();
      expect(result.guardianPauseSeconds!).toBeLessThan(15);
      expect(result.stopSeconds).not.toBeNull();
      // the queued agent's orders are read at the next pass (5 s), not after the other turns (51.3 s before, 6.1 s after)
      expect(result.stopSeconds!).toBeLessThan(15);
    } finally {
      host.stop();
    }
  });
});
