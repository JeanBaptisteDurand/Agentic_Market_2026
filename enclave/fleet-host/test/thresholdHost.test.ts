/**
 * The threshold order in the fleet host (spec S6 § 2 quater), and the green light on it (§ 2
 * quinquies), against the in-memory Hedera: one swap when the threshold is crossed and the oracles
 * agree, then closed; never twice (later turns, concurrent ticks, a relaunch on the same vault);
 * nothing while paused; ends at its date; above the soft limit, a request the owner approves.
 */
import { buildVaultRules, decodeHcsMessage, deriveHpkeKeyPair, JournalMessageSchema, rulesHash, type JournalMessage, type VaultRules } from "@am/sdk";
import { encodeFunctionData, keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { beforeEach, describe, expect, it } from "vitest";
import { AGENT_VAULT_ABI } from "../src/abi.ts";
import { agentKeyFromAccount, type AgentKey } from "../src/host/agentKey.ts";
import { createFleetHost, type FleetHost } from "../src/host/fleetHost.ts";
import type { HostKit } from "../src/kit.ts";
import { DEMO_SWAP_ROUTES, DEPLOYMENTS, fakeHedera, NOW, OWNER_ACCOUNT, VAULT, type FakeHedera } from "./fakeHedera.ts";

const hostAccount = privateKeyToAccount(keccak256(toBytes("threshold host test: host key")));
const HOST = hostAccount.address.toLowerCase();
const HBAR = 100_000_000n;
/** Chainlink 8 decimals and Supra 18 decimals, 1.2 % under the fake's default Chainlink price (0.05036552). */
const LOW_CHAINLINK = 4_976_000n;
const LOW_SUPRA = 49_780_000_000_000_000n;

/** The threshold order's rules: SaucerSwap USDC only, the order's amount as both caps, no top-up, the two routes. */
function orderRules(input: { amount?: number; softLimit?: number; endsAt?: number } = {}): VaultRules {
  const amount = input.amount ?? 1_000_000;
  return buildVaultRules({
    template: "threshold-order",
    tokens: [{ token: "0.0.5449", dailyCap: amount, maxPerOp: amount, ...(input.softLimit !== undefined ? { softLimit: input.softLimit } : {}) }],
    topUpToken: "0.0.5449",
    topUpDailyCap: 0,
    recipients: [],
    routerV2: "0.0.1414040",
    routerV1: "0.0.19264",
    endsAt: input.endsAt ?? NOW + 2 * 86_400,
    swapRoutes: DEMO_SWAP_ROUTES,
  });
}

const journalOf = (world: FakeHedera, topic: string): JournalMessage[] =>
  world.topicMessages(topic).map((m) => {
    const d = decodeHcsMessage(JournalMessageSchema, m.bytes);
    if (!d.ok) throw new Error(`bad journal message: ${d.reason}`);
    return d.message;
  });

describe("the threshold order in the fleet host", () => {
  let world: FakeHedera;
  let host: FleetHost;
  let kit: HostKit;
  let keys: AgentKey[];

  async function setup(rules: VaultRules) {
    world = fakeHedera({ rules });
    world.admit(HOST, "fleet-host");
    kit = {
      identity: hostAccount,
      hpke: await deriveHpkeKeyPair(toBytes(keccak256(toBytes("threshold host test: hpke")))),
      attestation: { document: async () => ({ v: 1, role: "fleet-host", address: HOST }) },
      version: "test",
    };
    keys = Array.from({ length: 4 }, (_, i) => agentKeyFromAccount(privateKeyToAccount(keccak256(toBytes(`threshold host test: agent ${i}`)))));
    host = newHost();
  }

  function newHost(reads = world.reads): FleetHost {
    return createFleetHost({
      kit,
      // Launches unsigned here: the owner's signature is tested in hardenFleet.test.ts.
      launchAuth: { required: false, maxAgentsPerOwner: 50 },
      reads,
      hcs: world.hcs,
      evm: world.evm,
      deployments: DEPLOYMENTS,
      now: world.now,
      sleep: async () => world.advance(2),
      waitMs: { orders: 0, funding: 0 },
      createKey: () => keys.shift()!,
    });
  }

  const request = (overrides: Record<string, unknown> = {}) => ({
    v: 1,
    name: "order-1",
    template: "threshold-order",
    ownerAccount: OWNER_ACCOUNT,
    vault: VAULT,
    vaultId: "0.0.7019502",
    ordersTopic: world.ordersTopic,
    rulesJson: world.rulesJson,
    params: { thresholdBps: 100 },
    aiModel: null,
    turnSeconds: 1800,
    ...overrides,
  });

  /** Launch, fund, activate and register the order (the owner's `registerAgent`). */
  async function start(overrides: Record<string, unknown> = {}, opts: { register?: boolean } = {}) {
    world.publishOrder(world.ordersTopic, { v: 1, type: "set-rules", rulesJson: world.rulesJson, rulesHash: rulesHash(world.rules) });
    const born = await host.launch(request(overrides));
    world.fund(born.agent.address, 25n * HBAR, "0.0.7019501");
    const active = await host.activate(born.agent.address);
    if (opts.register !== false) world.vault.agent = born.agent.address.toLowerCase() as `0x${string}`;
    return { address: born.agent.address.toLowerCase() as `0x${string}`, journal: () => journalOf(world, active.agent.journalTopic) };
  }

  async function check(seconds = 300) {
    world.advance(seconds);
    await host.tick();
  }

  const swaps = () => world.sent.filter((s) => s.fn === "swap");
  const drop = () => {
    world.setChainlink(LOW_CHAINLINK);
    world.setSupra(LOW_SUPRA);
  };

  beforeEach(async () => {
    await setup(orderRules());
  });

  it("checks again within seconds when the first check does not see the registration yet (the relay's lag), not a cadence later", async () => {
    const { address } = await start({}, { register: false });
    drop();
    await host.tick(); // the first check, at activation: the vault does not show the agent yet
    expect(swaps()).toEqual([]);
    world.vault.agent = address; // registerAgent becomes visible through the relay a few seconds later
    await check(15);
    expect(swaps()).toHaveLength(1);
  });

  it("records the reference at launch, then buys once when the price drops 1 % with both oracles agreeing, and closes", async () => {
    const { address, journal } = await start();
    // The price at launch is in `born` and in the decision line right after it, before any check.
    expect(journal()[0]).toMatchObject({ type: "born", text: "Born; reference 0.05036552 USD, buys at 0.04986186 USD or under." });
    // And typed (sdk `born.reference`), for the indexer and the agent page.
    expect(journal()[0]).toMatchObject({ reference: { price: "0.05036552", triggerPrice: "0.04986186" } });
    expect(JournalMessageSchema.parse(journal()[0])).toMatchObject({ type: "born", reference: { price: "0.05036552", triggerPrice: "0.04986186" } });
    expect(journal()[1]).toMatchObject({ type: "decision", decision: "watch", data: { refPrice: "0.05036552" } });
    await host.tick();
    const reference = journal().find((m) => m.type === "decision");
    expect(reference).toMatchObject({ decision: "watch", aiModel: null, data: { refPrice: "0.05036552", triggerPrice: "0.04986186", thresholdBps: "100" } });
    expect(reference).toMatchObject({ text: "Watching: buys 1.00 USDC of HBAR at 0.04986186 USD or under" });
    expect(host.status(address)).toMatchObject({ phase: "active", turnSeconds: 1800 });

    // Nothing changes: no new line (until the heartbeat), no swap.
    const lines = journal().length;
    await check();
    await check();
    expect(journal().length).toBe(lines);
    expect(swaps()).toEqual([]);

    drop();
    await check();
    expect(swaps()).toHaveLength(1);
    const [amountIn, minOut, path, venue] = swaps()[0]!.args as [bigint, bigint, string, number];
    expect(amountIn).toBe(1_000_000n);
    expect(minOut).toBeGreaterThan(0n);
    expect(venue).toBe(0); // V2 gives more WHBAR in the fake
    expect(path).toBe(DEMO_SWAP_ROUTES[0]!.path);
    expect(swaps()[0]!.from).toBe(address);
    expect(swaps()[0]!.outcome.status).toBe("success");
    const types = journal().map((m) => m.type);
    expect(types.slice(-3)).toEqual(["decision", "action", "decision"]);
    expect(journal().at(-1)).toMatchObject({ type: "decision", decision: "stop", reason: "Order filled once: closed." });
    expect(host.status(address).phase).toBe("stopped");

    // Never twice: later checks do nothing, even with the price still under the threshold.
    for (let i = 0; i < 5; i++) await check();
    expect(swaps()).toHaveLength(1);
    expect(world.sent.filter((s) => s.fn === "requestLargeSwap")).toEqual([]);
    expect(host.slots().used).toBe(0);
  });

  it("oracles that disagree at launch: no reference in born; the first check where they agree sets it", async () => {
    world.setSupra(52_000_000_000_000_000n); // 3.2 % above Chainlink
    const { journal } = await start();
    expect(journal()[0]).toMatchObject({ type: "born", text: expect.stringMatching(/^Born in the fleet host/) });
    expect(journal()[0]).not.toHaveProperty("reference");
    expect(journal().filter((m) => m.type === "decision")).toEqual([]);
    await host.tick();
    expect(journal().at(-1)).toMatchObject({ decision: "skip", reason: expect.stringMatching(/oracles differ/) });
    world.setSupra(50_360_000_000_000_000n);
    await check();
    expect(journal().at(-1)).toMatchObject({ decision: "watch", data: { refPrice: "0.05036552", triggerPrice: "0.04986186" } });
    drop();
    await check();
    expect(swaps()).toHaveLength(1);
  });

  it("no price both oracles agree on within 1 h of its first check: the order closes without buying", async () => {
    world.setSupra(52_000_000_000_000_000n);
    const { address, journal } = await start();
    await host.tick();
    for (let i = 0; i < 11; i++) await check(); // 55 minutes: still waiting for a reference
    expect(host.status(address).phase).toBe("active");
    await check(); // 1 hour
    expect(host.status(address).phase).toBe("stopped");
    expect(journal().at(-1)).toMatchObject({ decision: "stop", reason: expect.stringMatching(/within 1 h of the start: the order closes without buying/) });
    // A later agreement at a lower price buys nothing.
    drop();
    await check();
    expect(swaps()).toEqual([]);
  });

  it("concurrent ticks still send one swap", async () => {
    await start();
    await host.tick();
    drop();
    world.advance(300);
    await Promise.all([host.tick(), host.tick(), host.tick()]);
    await Promise.all([host.tick(), host.tick()]);
    expect(swaps()).toHaveLength(1);
  });

  it("crossed but the oracles disagree: nothing, with the reason, written once", async () => {
    const { journal } = await start();
    await host.tick();
    world.setChainlink(LOW_CHAINLINK);
    world.setSupra(52_000_000_000_000_000n); // Supra 4.5 % above Chainlink
    await check();
    await check();
    await check();
    expect(swaps()).toEqual([]);
    const skips = journal().filter((m) => m.type === "decision" && m.decision === "skip");
    expect(skips).toHaveLength(1);
    expect(skips[0]).toMatchObject({ reason: expect.stringMatching(/oracles differ by 4\.\d% \(limit 3\.0%\); nothing done in doubt/) });
    // They agree again: it buys.
    world.setSupra(LOW_SUPRA);
    await check();
    expect(swaps()).toHaveLength(1);
  });

  it("writes a heartbeat every announced turn while nothing changes (the panel's 2-turn rule)", async () => {
    const { journal } = await start();
    await host.tick();
    const before = journal().length;
    for (let i = 0; i < 6; i++) await check(); // 30 minutes
    expect(journal().length).toBe(before + 1);
    expect(journal().at(-1)).toMatchObject({ type: "decision", decision: "watch", text: "Watching: buys 1.00 USDC of HBAR at 0.04986186 USD or under" });
    expect(journal().some((m) => "text" in m && m.text === "All watched vaults look normal")).toBe(false);
  });

  it("ends at its date without buying", async () => {
    await setup(orderRules({ endsAt: NOW + 3600 }));
    const { address, journal } = await start();
    await host.tick();
    await check(3600);
    expect(swaps()).toEqual([]);
    expect(host.status(address).phase).toBe("stopped");
    expect(journal().at(-1)).toMatchObject({ decision: "stop", reason: expect.stringMatching(/end date/) });
    drop();
    await check();
    expect(swaps()).toEqual([]);
  });

  it("the Sentinel's pause wins: nothing while paused, one swap after the owner resumes", async () => {
    await start();
    await host.tick();
    world.vault.paused = true;
    drop();
    await check();
    await check();
    expect(swaps()).toEqual([]);
    world.vault.paused = false;
    await check();
    expect(swaps()).toHaveLength(1);
  });

  it("a refused swap (here by the host's own check of the vault's rules) closes the order: never tried again", async () => {
    const { address, journal } = await start();
    await host.tick();
    world.vault.routes.clear(); // the owner removed the routes after launch: the vault would refuse, our check sees it first
    drop();
    await check();
    expect(swaps()).toEqual([]);
    expect(journal().find((m) => m.type === "refusal")).toMatchObject({ refusedBy: "host", reason: expect.stringMatching(/swap route is not in the vault's rules/) });
    expect(host.status(address).phase).toBe("stopped");
    world.vault.routes.set(`0|${DEMO_SWAP_ROUTES[0]!.path}`, 0n);
    await check();
    expect(world.sent.filter((s) => s.fn === "swap" || s.fn === "requestLargeSwap")).toEqual([]);
  });

  it("refuses a launch on a vault that already swapped, and when that cannot be confirmed", async () => {
    // A first order fills.
    await start();
    await host.tick();
    drop();
    await check();
    expect(swaps()).toHaveLength(1);
    // The owner removes the agent and launches again on the same vault (after a host restart, say).
    world.vault.agent = "0x0000000000000000000000000000000000000000";
    host = newHost();
    await expect(host.launch(request({ name: "order-2" }))).rejects.toMatchObject({ code: "vault-not-ready", message: expect.stringMatching(/already swapped/) });
    // Even once the day's spend has rolled out of the window, the vault's Swapped log remains.
    world.vault.spent.clear();
    await expect(host.launch(request({ name: "order-2" }))).rejects.toMatchObject({ code: "vault-not-ready" });
  });

  it("refuses a launch when the mirror node cannot say whether the vault swapped", async () => {
    world.publishOrder(world.ordersTopic, { v: 1, type: "set-rules", rulesJson: world.rulesJson, rulesHash: rulesHash(world.rules) });
    world.setMirrorDown(true);
    await expect(host.launch(request())).rejects.toMatchObject({ code: "vault-not-ready", message: expect.stringMatching(/cannot confirm/) });
    world.setMirrorDown(false);
    await expect(host.launch(request())).resolves.toMatchObject({ agent: { phase: "born" } });
  });

  it("refuses rules whose first token is not SaucerSwap USDC, and bad params", async () => {
    await setup(
      buildVaultRules({
        template: "threshold-order",
        tokens: [{ token: "0.0.429274", dailyCap: 1_000_000, maxPerOp: 1_000_000 }],
        topUpToken: "0.0.429274",
        topUpDailyCap: 0,
        recipients: [],
        endsAt: NOW + 86_400,
      }),
    );
    world.publishOrder(world.ordersTopic, { v: 1, type: "set-rules", rulesJson: world.rulesJson, rulesHash: rulesHash(world.rules) });
    await expect(host.launch(request())).rejects.toMatchObject({ code: "bad-request", message: expect.stringMatching(/Threshold order trades SaucerSwap USDC/) });
    await expect(host.launch(request({ params: { thresholdBps: 0 } }))).rejects.toMatchObject({ code: "bad-request" });
  });

  describe("the green light on the order (above the soft limit)", () => {
    beforeEach(async () => {
      await setup(orderRules({ amount: 1_500_000, softLimit: 1_000_000 }));
    });

    it("asks the owner, makes exactly that swap once approved, then closes", async () => {
      const { address, journal } = await start();
      await host.tick();
      drop();
      await check();
      expect(swaps()).toEqual([]);
      const asked = world.sent.filter((s) => s.fn === "requestLargeSwap");
      expect(asked).toHaveLength(1);
      expect(journal().find((m) => m.type === "approval-request")).toMatchObject({ id: "1", amount: "1500000", tokenId: "0.0.5449" });
      // Waiting: no second request, no swap.
      await check();
      await check();
      expect(world.sent.filter((s) => s.fn === "requestLargeSwap")).toHaveLength(1);
      expect(swaps()).toEqual([]);

      world.approve(1n);
      await check();
      expect(swaps()).toHaveLength(1);
      expect(swaps()[0]!.args).toEqual(asked[0]!.args);
      expect(swaps()[0]!.outcome.status).toBe("success");
      expect(world.vault.requests[0]!.executed).toBe(true);
      expect(journal().at(-1)).toMatchObject({ decision: "stop", reason: "Order filled once, as the owner approved: closed." });
      expect(host.status(address).phase).toBe("stopped");
      for (let i = 0; i < 4; i++) await check();
      expect(swaps()).toHaveLength(1);
      expect(world.sent.filter((s) => s.fn === "requestLargeSwap")).toHaveLength(1);
    });

    it("a request not approved within 1 hour expires: nothing swapped, and the order watches again", async () => {
      await start();
      await host.tick();
      drop();
      await check();
      for (let i = 0; i < 12; i++) await check(); // 1 hour later
      expect(swaps()).toEqual([]);
      await check();
      // The old request was dropped; the price is still under the threshold, so it asks again.
      expect(world.sent.filter((s) => s.fn === "requestLargeSwap")).toHaveLength(2);
      expect(swaps()).toEqual([]);
      // An approval of the old request is refused by the vault (replaced by a newer one).
      expect(() => world.approve(1n)).toThrow();
    });

    it("paused between its gate and the approved swap: nothing sent, and the approval is used after the resume", async () => {
      // The Sentinel pauses the vault right after the host read the request (before the executor's check).
      const requestOf = encodeFunctionData({ abi: AGENT_VAULT_ABI, functionName: "requestOf", args: [1n] }).slice(0, 10);
      let pauseOnRequestRead = false;
      host = newHost({
        ...world.reads,
        ethCall: async (call) => {
          if (pauseOnRequestRead && call.data.startsWith(requestOf)) {
            pauseOnRequestRead = false;
            world.vault.paused = true;
          }
          return world.reads.ethCall(call);
        },
      });
      const { address, journal } = await start();
      await host.tick();
      drop();
      await check();
      const asked = world.sent.filter((s) => s.fn === "requestLargeSwap");
      expect(asked).toHaveLength(1);
      world.approve(1n);
      pauseOnRequestRead = true;
      await check();
      expect(world.vault.paused).toBe(true);
      expect(swaps()).toEqual([]);
      expect(host.status(address).phase).toBe("active"); // not closed: the order still holds its approval
      expect(journal().find((m) => m.type === "refusal")).toMatchObject({ refusedBy: "host", reason: expect.stringMatching(/paused/) });
      await check(); // still paused: nothing
      expect(swaps()).toEqual([]);
      world.vault.paused = false;
      await check();
      expect(swaps()).toHaveLength(1);
      expect(swaps()[0]!.args).toEqual(asked[0]!.args);
      expect(swaps()[0]!.outcome.status).toBe("success");
      expect(world.sent.filter((s) => s.fn === "requestLargeSwap")).toHaveLength(1);
      expect(journal().at(-1)).toMatchObject({ decision: "stop", reason: "Order filled once, as the owner approved: closed." });
    });

    it("a request whose id is missing from the receipt: the id is read back from the vault, and the order asks once", async () => {
      world.dropReceiptLogs("requestLargeSwap");
      const { journal } = await start();
      await host.tick();
      drop();
      await check();
      expect(journal().find((m) => m.type === "approval-request")).toMatchObject({ id: "1" });
      for (let i = 0; i < 3; i++) await check();
      expect(world.sent.filter((s) => s.fn === "requestLargeSwap")).toHaveLength(1);
      world.approve(1n);
      await check();
      expect(swaps()).toHaveLength(1);
      expect(swaps()[0]!.outcome.status).toBe("success");
    });

    it("a request whose id can be neither read nor recovered closes the order: never asked again", async () => {
      world.dropReceiptLogs("requestLargeSwap");
      const pendingRequestOf = encodeFunctionData({ abi: AGENT_VAULT_ABI, functionName: "pendingRequestOf", args: [2] }).slice(0, 10);
      host = newHost({
        ...world.reads,
        ethCall: async (call) => {
          if (call.data.startsWith(pendingRequestOf)) throw new Error("the relay is down");
          return world.reads.ethCall(call);
        },
      });
      const { address, journal } = await start();
      await host.tick();
      drop();
      await check();
      expect(world.sent.filter((s) => s.fn === "requestLargeSwap")).toHaveLength(1);
      expect(journal().find((m) => m.type === "error")).toMatchObject({ reason: expect.stringMatching(/id could not be read/) });
      expect(journal().at(-1)).toMatchObject({ decision: "stop", reason: expect.stringMatching(/could not be tracked: closed, never asked again/) });
      expect(host.status(address).phase).toBe("stopped");
      for (let i = 0; i < 4; i++) await check();
      expect(world.sent.filter((s) => s.fn === "requestLargeSwap" || s.fn === "swap")).toHaveLength(1);
    });

    it("an approval that comes after the 30-minute window is not used: the order watches again", async () => {
      await start();
      await host.tick();
      drop();
      await check();
      world.approve(1n);
      world.vault.paused = true; // the Sentinel pauses before the host uses the approval
      for (let i = 0; i < 7; i++) await check(); // 35 minutes: the approval has lapsed
      world.vault.paused = false;
      await check();
      expect(swaps()).toEqual([]);
      expect(world.sent.filter((s) => s.fn === "requestLargeSwap")).toHaveLength(2);
    });
  });
});
