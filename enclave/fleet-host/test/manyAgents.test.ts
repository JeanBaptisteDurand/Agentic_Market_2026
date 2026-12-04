/**
 * Many agents in one host (docs/load.md § 4): an agent's slow turn never holds the others nor the
 * Sentinel back, and the Sentinel pauses before it writes (spec F10, step 4).
 */
import { decodeHcsMessage, deriveHpkeKeyPair, JournalMessageSchema, rulesHash } from "@am/sdk";
import { keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { agentKeyFromAccount, type AgentKey } from "../src/host/agentKey.ts";
import type { AiDecider } from "../src/host/ai.ts";
import { createFleetHost, TURN_LANES } from "../src/host/fleetHost.ts";
import type { HostKit } from "../src/kit.ts";
import { DEPLOYMENTS, fakeHedera, OWNER_ACCOUNT, signedLaunch, type FakeHedera } from "./fakeHedera.ts";

const HBAR = 100_000_000n;
const AI_MODEL = "deepseek/deepseek-v4.1-flash-1017";
const hostAccount = privateKeyToAccount(keccak256(toBytes("many agents test: host")));
const vaultOf = (i: number) => `0x${(0x7a000000 + i).toString(16).padStart(40, "7")}` as `0x${string}`;
const tick = () => new Promise((r) => setTimeout(r, 5));

/** An AI double that answers only when released (a slow model, held as long as the test wants). */
function heldAi() {
  const waiting: Array<() => void> = [];
  const ai: AiDecider = {
    model: AI_MODEL,
    async decide(request) {
      await new Promise<void>((resolve) => waiting.push(resolve));
      return { ok: true, answer: { buy: false, amount: request.bounds.maxAmount, reason: "Wait." }, model: AI_MODEL, receiptHash: null, purchase: null };
    },
  };
  return { ai, waiting, release: () => waiting.splice(0).forEach((r) => r()) };
}

async function fleet(world: FakeHedera, dca: number, ai: AiDecider, hcs = world.hcs, evm = world.evm) {
  world.admit(hostAccount.address, "fleet-host");
  const kit: HostKit = {
    identity: hostAccount,
    hpke: await deriveHpkeKeyPair(toBytes(keccak256(toBytes("many agents test: hpke")))),
    attestation: { document: async () => ({ v: 1, role: "fleet-host", address: hostAccount.address.toLowerCase() }) },
    version: "test",
  };
  const keys: AgentKey[] = Array.from({ length: dca + 1 }, (_, i) => agentKeyFromAccount(privateKeyToAccount(keccak256(toBytes(`many agents test: agent ${i}`)))));
  const host = createFleetHost({
    kit,
    reads: world.reads,
    hcs,
    evm,
    deployments: DEPLOYMENTS,
    ai,
    maxAgents: dca + 1,
    // signed launches as in production; one owner holds every agent here: this measures many agents in one host, not the per-owner cap
    launchAuth: { maxAgentsPerOwner: dca + 1 },
    now: world.now,
    sleep: async () => world.advance(2),
    waitMs: { orders: 0, funding: 0 },
    createKey: () => keys.shift()!,
  });
  const signed = <T extends Record<string, unknown>>(body: T) => signedLaunch(body, hostAccount.address, Math.floor(world.now() / 1000));
  for (let i = 0; i < dca; i++) {
    world.newVault(vaultOf(i), world.rules);
    world.publishOrder(`0.0.${8_500_000 + i}`, { v: 1, type: "set-rules", rulesJson: world.rulesJson, rulesHash: rulesHash(world.rules) });
    const born = await host.launch(signed({ v: 1, name: `dca-${i}`, template: "smart-dca-plus", ownerAccount: OWNER_ACCOUNT, vault: vaultOf(i), vaultId: `0.0.${7_400_000 + i}`, ordersTopic: `0.0.${8_500_000 + i}`, rulesJson: world.rulesJson, aiModel: AI_MODEL, turnSeconds: 3600 }));
    const address = born.agent.address.toLowerCase() as `0x${string}`;
    world.fund(address, 25n * HBAR, `0.0.${7_500_000 + i}`);
    await host.activate(address);
    world.vaults.get(vaultOf(i))!.agent = address;
  }
  // the Sentinel last, as in the demo: after the agents it watches
  const ordersTopic = "0.0.8599999";
  const watch = Array.from({ length: Math.min(dca, 4) }, (_, i) => ({ name: `dca-${i}`, account: `0.0.${7_500_000 + i}`, vault: vaultOf(i) }));
  const born = await host.launch(signed({ v: 1, name: "sentinel-1", template: "sentinel", ownerAccount: OWNER_ACCOUNT, vault: null, ordersTopic, rulesJson: null, aiModel: null, turnSeconds: 1800, watch }));
  const sentinel = born.agent.address.toLowerCase() as `0x${string}`;
  for (const w of watch) world.vaults.get(w.vault)!.guardian = sentinel;
  world.fund(sentinel, 25n * HBAR, "0.0.7599999");
  const active = await host.activate(sentinel);
  return { host, sentinel, ordersTopic, journal: active.agent.journalTopic };
}

describe("many agents in one host", () => {
  it("steps the agents side by side, at most TURN_LANES at once: a slow turn never holds the Sentinel's pause", async () => {
    const world = fakeHedera();
    const slow = heldAi();
    const { host, ordersTopic } = await fleet(world, TURN_LANES + 4, slow.ai);
    world.advance(3600);
    world.publishOrder(ordersTopic, { v: 1, type: "test-sentinel", test: true, reading: { source: "supra", price: "0.0600", ageSeconds: 0 }, target: null });
    const pass = host.tick();
    for (let i = 0; i < 100 && (slow.waiting.length < TURN_LANES || !world.vaults.get(vaultOf(0))!.paused); i++) await tick();
    // every lane is held by an agent waiting for its AI decision, and the guardian has paused anyway
    expect(slow.waiting).toHaveLength(TURN_LANES);
    expect(world.vaults.get(vaultOf(0))!.paused).toBe(true);
    // the others get a lane as the first ones end
    while (slow.waiting.length > 0) {
      slow.release();
      for (let i = 0; i < 20 && slow.waiting.length === 0; i++) await tick();
    }
    await pass;
  });

  it("reads a queued agent's orders while every lane is busy: a stop is acknowledged at the next pass, and that agent never turns", async () => {
    const world = fakeHedera();
    const slow = heldAi();
    const dca = TURN_LANES + 4;
    const { host } = await fleet(world, dca, slow.ai);
    world.advance(3600);
    const first = host.tick();
    for (let i = 0; i < 100 && slow.waiting.length < TURN_LANES; i++) await tick();
    expect(slow.waiting).toHaveLength(TURN_LANES);
    const last = `dca-${dca - 1}`;
    world.publishOrder(`0.0.${8_500_000 + dca - 1}`, { v: 1, type: "stop", zeroAllowances: false });
    world.advance(5);
    const second = host.tick();
    const phaseOf = () => host.list().find((a) => a.name === last)!.phase;
    for (let i = 0; i < 100 && phaseOf() !== "stopped"; i++) await tick();
    // acknowledged while the 8 lanes are still held by slow AI decisions (before: only once a lane freed)
    expect(phaseOf()).toBe("stopped");
    expect(slow.waiting).toHaveLength(TURN_LANES);
    while (slow.waiting.length > 0) {
      slow.release();
      for (let i = 0; i < 20 && slow.waiting.length === 0; i++) await tick();
    }
    await Promise.all([first, second]);
    expect(host.list().find((a) => a.name === last)!.turn).toBe(0);
    expect(host.list().filter((a) => a.name.startsWith("dca-") && a.turn === 1)).toHaveLength(dca - 1);
  });

  it("agents turning side by side share one cold Chainlink history refresh: no burst of round reads on the relay", async () => {
    const world = fakeHedera();
    const plain = world.reads.ethCall;
    const GET_ROUND_DATA = "0x9a6fc8f5";
    let roundReads = 0;
    // each round read takes a moment, as on the relay: lanes overlap while the cache is cold
    world.reads.ethCall = async (call) => {
      if (call.to.toLowerCase() === DEPLOYMENTS.chainlinkHbarUsd && call.data.startsWith(GET_ROUND_DATA)) {
        roundReads++;
        await new Promise((r) => setTimeout(r, 1));
      }
      return plain(call);
    };
    const instant: AiDecider = { model: AI_MODEL, decide: async (r) => ({ ok: true, answer: { buy: false, amount: r.bounds.maxAmount, reason: "Wait." }, model: AI_MODEL, receiptHash: null, purchase: null }) };
    const { host } = await fleet(world, TURN_LANES + 1, instant);
    world.advance(3600);
    await host.tick();
    const turned = host.list().filter((a) => a.name.startsWith("dca-") && a.turn > 0);
    expect(turned).toHaveLength(TURN_LANES + 1);
    // the 8 lanes share one refresh (48 reads at most), the 9th agent's turn reads further back
    // once the cache is warm: two refreshes' budget in all (421 reads before, one walk per agent)
    expect(roundReads).toBeGreaterThan(0);
    expect(roundReads).toBeLessThanOrEqual(2 * 48);
  });

  it("the Sentinel sends its pauses before it writes the decision, the alerts and the actions, in that order", async () => {
    const world = fakeHedera();
    const events: string[] = [];
    const sentinelJournal = { topic: "" };
    const hcs = { ...world.hcs, submit: async (...args: Parameters<FakeHedera["hcs"]["submit"]>) => {
      const decoded = decodeHcsMessage(JournalMessageSchema, args[3]);
      if (args[2] === sentinelJournal.topic) events.push(`journal:${decoded.ok ? decoded.message.type : "?"}`);
      return world.hcs.submit(...args);
    } };
    const evm = { send: async (...args: Parameters<FakeHedera["evm"]["send"]>) => {
      const outcome = await world.evm.send(...args);
      if (world.sent.at(-1)?.fn === "pause") events.push("tx:pause");
      return outcome;
    } };
    const instant: AiDecider = { model: AI_MODEL, decide: async (r) => ({ ok: true, answer: { buy: false, amount: r.bounds.maxAmount, reason: "Wait." }, model: AI_MODEL, receiptHash: null, purchase: null }) };
    const { host, ordersTopic, journal } = await fleet(world, 3, instant, hcs, evm);
    sentinelJournal.topic = journal!;
    events.length = 0;
    world.publishOrder(ordersTopic, { v: 1, type: "test-sentinel", test: true, reading: { source: "supra", price: "0.0600", ageSeconds: 0 }, target: null });
    world.advance(5);
    await host.tick();
    const firstLine = events.findIndex((e) => e === "journal:decision");
    expect(events.filter((e) => e === "tx:pause")).toHaveLength(3);
    expect(events.lastIndexOf("tx:pause")).toBeLessThan(firstLine);
    expect(events.slice(firstLine)).toEqual(["journal:decision", "journal:alert", "journal:alert", "journal:alert", "journal:action", "journal:action", "journal:action"]);
  });
});
