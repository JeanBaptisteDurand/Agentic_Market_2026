/**
 * Red team, goal 6: the fleet host and the vault from the network (docs/security-review.md).
 * Each test is an attack that worked before its fix, run against the in-memory Hedera:
 * - P1: a pool moved just before a Smart DCA+ turn hides in its own reference (the quote under
 *   test was part of the mean it is compared with);
 * - P2: a threshold order fired on a moved pool with no comparison at all (one shot, its trigger
 *   price is public in `born`);
 * - P3: a vault test whose local "it breaks the rules" reading is stale (the 24 h window rolled
 *   between the read and the send) became a real swap with a minimum output of 1;
 * - P4: a Sentinel that guards none of the vaults it watches kept its slot for ever;
 * - P5: an unauthenticated launch made the host read 129 contract values on its relay before it
 *   refused (16 watched vaults × 8), with no limit: a flood of them starves the running agents.
 */
import { buildVaultRules, decodeHcsMessage, deriveHpkeKeyPair, JournalMessageSchema, rulesHash, type JournalMessage, type VaultRules } from "@am/sdk";
import { keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { beforeEach, describe, expect, it } from "vitest";
import { agentKeyFromAccount, type AgentKey } from "../src/host/agentKey.ts";
import { createFleetHost, HostError, type FleetHost } from "../src/host/fleetHost.ts";
import type { AgentEvm, HostKit } from "../src/kit.ts";
import { DEMO_SWAP_ROUTES, DEPLOYMENTS, fakeHedera, NOW, OWNER_ACCOUNT, SAUCER_USDC, VAULT, type FakeHedera } from "./fakeHedera.ts";

const hostAccount = privateKeyToAccount(keccak256(toBytes("red team fleet: host key")));
const HOST = hostAccount.address.toLowerCase();
const HBAR = 100_000_000n;
/** The fake's honest pools (test S9): WHBAR base units per 1 USDC in. */
const V2_RATE = 42_380_807n;
const V1_RATE = 39_469_369n;
/** Both pools moved 18 % against the buyer: past the 15 % drift bound, under the 25 % venue gap. */
const moved = (rate: bigint) => (rate * 82n) / 100n;

const journalOf = (world: FakeHedera, topic: string): JournalMessage[] =>
  world.topicMessages(topic).map((m) => {
    const d = decodeHcsMessage(JournalMessageSchema, m.bytes);
    if (!d.ok) throw new Error(`bad journal message: ${d.reason}`);
    return d.message;
  });

let world: FakeHedera;
let kit: HostKit;
let keys: AgentKey[];

async function setup(rules?: VaultRules) {
  world = fakeHedera(rules ? { rules } : {});
  world.admit(HOST, "fleet-host");
  kit = {
    identity: hostAccount,
    hpke: await deriveHpkeKeyPair(toBytes(keccak256(toBytes("red team fleet: hpke")))),
    attestation: { document: async () => ({ v: 1, role: "fleet-host", address: HOST }) },
    version: "test",
  };
  keys = Array.from({ length: 6 }, (_, i) => agentKeyFromAccount(privateKeyToAccount(keccak256(toBytes(`red team fleet: agent ${i}`)))));
}

function newHost(evm: AgentEvm = world.evm, reads = world.reads): FleetHost {
  return createFleetHost({
    kit,
    // Launches unsigned here: the owner's signature is tested in hardenFleet.test.ts.
    launchAuth: { required: false, maxAgentsPerOwner: 50 },
    reads,
    hcs: world.hcs,
    evm,
    deployments: DEPLOYMENTS,
    now: world.now,
    sleep: async () => world.advance(2),
    waitMs: { orders: 0, funding: 0 },
    createKey: () => keys.shift()!,
  });
}

/** Launch, fund, activate and register an agent on the fake vault (the owner's `registerAgent`). */
async function start(host: FleetHost, request: Record<string, unknown>) {
  world.publishOrder(world.ordersTopic, { v: 1, type: "set-rules", rulesJson: world.rulesJson, rulesHash: rulesHash(world.rules) });
  const born = await host.launch({
    v: 1,
    ownerAccount: OWNER_ACCOUNT,
    vault: VAULT,
    vaultId: "0.0.7019502",
    ordersTopic: world.ordersTopic,
    rulesJson: world.rulesJson,
    ...request,
  });
  const address = born.agent.address.toLowerCase() as `0x${string}`;
  world.fund(address, 25n * HBAR, "0.0.7019501");
  const active = await host.activate(address);
  world.vault.agent = address;
  return { address, journal: () => journalOf(world, active.agent.journalTopic) };
}

const madeSwaps = () => world.sent.filter((s) => s.fn === "swap" && s.outcome.status === "success");

describe("red team goal 6: the fleet host and the vault from the network", () => {
  describe("P1: Smart DCA+ judges a quote against the pool's earlier quotes only", () => {
    beforeEach(async () => {
      await setup();
    });

    it("does not buy on pools moved 18 % before its turn, after three honest turns", async () => {
      const host = newHost();
      const { journal } = await start(host, { name: "dca-1", template: "smart-dca-plus", aiModel: null, turnSeconds: 3600 });
      for (let i = 0; i < 3; i++) {
        world.advance(3600);
        await host.tick();
      }
      expect(madeSwaps()).toHaveLength(3);
      // The attacker moves both pools (so V1 and V2 still agree) just before the next turn.
      world.setPoolRates(moved(V2_RATE), moved(V1_RATE));
      world.advance(3600);
      await host.tick();
      expect(madeSwaps()).toHaveLength(3);
      const last = journal().filter((m) => m.type === "decision").at(-1) as Extract<JournalMessage, { type: "decision" }>;
      expect(last.decision).toBe("skip");
      expect(last.reason).toMatch(/pool moved 18\.\d% from its own recent quotes/);
      // The pools come back: the agent buys again.
      world.setPoolRates(V2_RATE, V1_RATE);
      world.advance(3600);
      await host.tick();
      expect(madeSwaps()).toHaveLength(4);
    });
  });

  describe("P2: the threshold order compares its firing quote with the pool's own recent quotes", () => {
    beforeEach(async () => {
      await setup(
        buildVaultRules({
          template: "threshold-order",
          tokens: [{ token: "0.0.5449", dailyCap: 1_000_000, maxPerOp: 1_000_000 }],
          topUpToken: "0.0.5449",
          topUpDailyCap: 0,
          recipients: [],
          routerV2: "0.0.1414040",
          routerV1: "0.0.19264",
          endsAt: NOW + 2 * 86_400,
          swapRoutes: DEMO_SWAP_ROUTES,
        }),
      );
    });

    it("holds when the threshold is crossed on moved pools, and fires once they are back", async () => {
      const host = newHost();
      const { journal } = await start(host, { name: "order-1", template: "threshold-order", params: { thresholdBps: 100 }, aiModel: null, turnSeconds: 1800 });
      for (let i = 0; i < 3; i++) {
        world.advance(300);
        await host.tick();
      }
      expect(madeSwaps()).toHaveLength(0);
      // The trigger price is public (`born`): the attacker moves both pools as the oracles reach it.
      world.setPoolRates(moved(V2_RATE), moved(V1_RATE));
      world.setChainlink(4_976_000n);
      world.setSupra(49_780_000_000_000_000n);
      world.advance(300);
      await host.tick();
      expect(madeSwaps()).toHaveLength(0);
      const held = journal().filter((m) => m.type === "decision").at(-1) as Extract<JournalMessage, { type: "decision" }>;
      expect(held.reason).toMatch(/pool moved 18\.\d% from its own recent quotes/);
      world.setPoolRates(V2_RATE, V1_RATE);
      world.advance(300);
      await host.tick();
      expect(madeSwaps()).toHaveLength(1);
      expect(madeSwaps()[0]!.args[1]).toBe((((1_000_000n * V2_RATE) / 1_000_000n) * 9_900n) / 10_000n);
    });
  });

  describe("P3: a vault test can never fill, even when the vault lets it through", () => {
    beforeEach(async () => {
      await setup();
    });

    it("sends the test swap with an unreachable minimum output", async () => {
      // The relay's reading lags the vault: between the host's local check and the send, the hour
      // turned and yesterday's spend left the 24 h window (simulated by clearing it at send time).
      const rolling: AgentEvm = {
        send: async (key, call) => {
          world.vault.spent.clear();
          return world.evm.send(key, call);
        },
      };
      const host = newHost(rolling);
      const { journal } = await start(host, { name: "dca-1", template: "smart-dca-plus", aiModel: null, turnSeconds: 3600 });
      world.vault.spent.set(SAUCER_USDC, 1_800_000n); // 0.20 USDC left of 2.00 when the host reads
      // The owner's test: 0.40 USDC, over what the host reads as left, under the per-operation maximum.
      world.publishOrder(world.ordersTopic, { v: 1, type: "test-vault", tokenId: "0.0.5449", amount: "400000" });
      world.advance(5);
      await host.tick();
      const attempt = world.sent.find((s) => s.fn === "swap" && (s.args[0] as bigint) === 400_000n)!;
      expect(attempt).toBeDefined();
      expect(attempt.args[1]).toBe(2n ** 256n - 1n);
      expect(attempt.outcome.status).toBe("reverted");
      expect(journal().some((m) => m.type === "action" && m.op === "swap" && m.amountIn === "400000")).toBe(false);
      expect(journal().find((m) => m.type === "refusal" && m.test)).toMatchObject({ amount: "400000", refusedBy: "vault" });
    });
  });

  describe("P4: a Sentinel that guards none of its vaults frees its slot", () => {
    beforeEach(async () => {
      await setup();
    });

    it("stops after 2 hours when it is the guardian of no watched vault", async () => {
      const host = newHost();
      // Anyone can launch a Sentinel watching any vault of the public factory, and fund it with 1 HBAR.
      const born = await host.launch({
        v: 1,
        name: "sentinel-x",
        template: "sentinel",
        ownerAccount: OWNER_ACCOUNT,
        vault: null,
        ordersTopic: "0.0.8101",
        rulesJson: null,
        aiModel: null,
        turnSeconds: 1800,
        watch: [{ name: "dca-1", account: null, vault: VAULT }],
      });
      const address = born.agent.address.toLowerCase() as `0x${string}`;
      world.fund(address, 2n * HBAR, "0.0.7019701");
      await host.activate(address);
      expect(host.slots().used).toBe(1);
      for (let t = 0; t < 2 * 3600 + 600; t += 300) {
        world.advance(300);
        await host.tick();
      }
      expect(host.status(address).phase).toBe("stopped");
      expect(host.slots().used).toBe(0);
    });

    it("keeps running while it guards one of its vaults", async () => {
      const host = newHost();
      const born = await host.launch({
        v: 1,
        name: "sentinel-1",
        template: "sentinel",
        ownerAccount: OWNER_ACCOUNT,
        vault: null,
        ordersTopic: "0.0.8101",
        rulesJson: null,
        aiModel: null,
        turnSeconds: 1800,
        watch: [{ name: "dca-1", account: null, vault: VAULT }],
      });
      const address = born.agent.address.toLowerCase() as `0x${string}`;
      world.vault.guardian = address;
      world.fund(address, 2n * HBAR, "0.0.7019701");
      await host.activate(address);
      for (let t = 0; t < 3 * 3600; t += 300) {
        world.advance(300);
        await host.tick();
      }
      expect(host.status(address).phase).toBe("active");
    });
  });

  describe("P5: a flood of unauthenticated launches cannot starve the running agents' reads", () => {
    beforeEach(async () => {
      await setup();
    });

    it("bounds the launches in flight and per minute, and stops reading at the first owner that differs", async () => {
      // 16 vaults of 16 different owners: every launch is refused, after reading them.
      const watch = Array.from({ length: 16 }, (_, i) => {
        const vault = `0x${(0xa000 + i).toString(16).padStart(40, "0")}` as `0x${string}`;
        world.newVault(vault, world.rules, `0x${(0xb000 + i).toString(16).padStart(40, "0")}` as `0x${string}`);
        return { name: `dca-${i + 1}`, account: null, vault };
      });
      let calls = 0;
      const counting = { ...world.reads, ethCall: (call: Parameters<typeof world.reads.ethCall>[0]) => ((calls += 1), world.reads.ethCall(call)) };
      const host = newHost(world.evm, counting);
      const attempts = await Promise.allSettled(
        Array.from({ length: 40 }, (_, i) =>
          host.launch({ v: 1, name: `s-${i}`, template: "sentinel", ownerAccount: OWNER_ACCOUNT, vault: null, ordersTopic: "0.0.8101", rulesJson: null, aiModel: null, turnSeconds: 1800, watch }),
        ),
      );
      const codes = attempts.map((a) => (a.status === "rejected" && a.reason instanceof HostError ? a.reason.code : "?"));
      expect(codes.every((c) => c === "bad-request" || c === "busy")).toBe(true);
      expect(codes.filter((c) => c === "busy").length).toBeGreaterThan(0);
      // Before: 40 × (1 + 16 × 8) = 5160 reads. Now: 4 launches in flight, each stopping at the second vault.
      expect(calls).toBeLessThanOrEqual(4 * (1 + 2 * 8));
      // A minute later, an honest launch goes through.
      world.advance(61);
      const ok = await host.launch({
        v: 1, name: "sentinel-1", template: "sentinel", ownerAccount: OWNER_ACCOUNT, vault: null, ordersTopic: "0.0.8101", rulesJson: null, aiModel: null, turnSeconds: 1800,
        watch: [{ name: "dca-1", account: null, vault: VAULT }],
      });
      expect(ok.agent.phase).toBe("born");
    });

    it("does not count launches refused before any read, so junk launches cannot keep an honest one busy (review)", async () => {
      let calls = 0;
      const counting = { ...world.reads, ethCall: (call: Parameters<typeof world.reads.ethCall>[0]) => ((calls += 1), world.reads.ethCall(call)) };
      const host = newHost(world.evm, counting);
      const sentinel = { v: 1, template: "sentinel", ownerAccount: OWNER_ACCOUNT, ordersTopic: "0.0.8101", aiModel: null, turnSeconds: 1800 };
      // 60 junk launches in the same minute, each refused without reading the chain.
      const junk = await Promise.allSettled(
        Array.from({ length: 60 }, (_, i) =>
          host.launch({ ...sentinel, name: `junk-${i}`, vault: VAULT, rulesJson: world.rulesJson, watch: [{ name: "dca-1", account: null, vault: VAULT }] }),
        ),
      );
      const codes = junk.map((a) => (a.status === "rejected" && a.reason instanceof HostError ? a.reason.code : "?"));
      expect(codes.every((c) => c === "bad-request")).toBe(true);
      expect(calls).toBe(0);
      // Same minute: the honest launch is not answered `busy`.
      const ok = await host.launch({ ...sentinel, name: "sentinel-1", vault: null, rulesJson: null, watch: [{ name: "dca-1", account: null, vault: VAULT }] });
      expect(ok.agent.phase).toBe("born");
    });
  });
});
