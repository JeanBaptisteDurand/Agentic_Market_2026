/**
 * The open items of the red team's goal 6 (docs/security-review.md), closed:
 * - the price floor: the owner's rules carry each route's floor (`minRate`, set by the MCP at
 *   launch); the vault refuses a swap under it whatever the host sends, and an agent whose pool
 *   moved past it skips its turn (no swap sent, no loop), then buys again once the pool is back;
 * - a quote at every turn: a fresh agent has a pool reference after its first turns, buy or not;
 * - authenticated launches: only the vault owner's key (as the mirror node shows it) can launch,
 *   for this host, for a short time, once; refused before any chain read; live agents capped per
 *   owner; an optional owner allowlist.
 */
import { PrivateKey } from "@hiero-ledger/sdk";
import { canonicalRulesJson, decodeHcsMessage, deriveHpkeKeyPair, JournalMessageSchema, rulesHash, type JournalMessage } from "@am/sdk";
import { encodeFunctionData, keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { beforeEach, describe, expect, it } from "vitest";
import { AGENT_VAULT_ABI } from "../src/abi.ts";
import { agentKeyFromAccount, type AgentKey } from "../src/host/agentKey.ts";
import { createFleetHost, HostError, type FleetHost, type FleetHostOptions } from "../src/host/fleetHost.ts";
import type { HostKit } from "../src/kit.ts";
import { DEMO_SWAP_ROUTES, demoRules, DEPLOYMENTS, fakeHedera, NOW, OWNER, OWNER_ACCOUNT, signedLaunch, VAULT, type FakeHedera } from "./fakeHedera.ts";

const hostAccount = privateKeyToAccount(keccak256(toBytes("harden fleet: host key")));
const HOST = hostAccount.address.toLowerCase();
const HBAR = 100_000_000n;
const V2_RATE = 42_380_807n;
const V1_RATE = 39_469_369n;
/** The MCP's floor for the demo rules (0.50 USDC per trade): half of each pool's rate, × 1e18 per base unit in. */
const V2_FLOOR = 21_190_403n * 10n ** 12n;
const V1_FLOOR = 19_734_684n * 10n ** 12n;
const FLOORED_ROUTES = [
  { ...DEMO_SWAP_ROUTES[0]!, minRate: V2_FLOOR },
  { ...DEMO_SWAP_ROUTES[1]!, minRate: V1_FLOOR },
];

const journalOf = (world: FakeHedera, topic: string): JournalMessage[] =>
  world.topicMessages(topic).map((m) => {
    const d = decodeHcsMessage(JournalMessageSchema, m.bytes);
    if (!d.ok) throw new Error(`bad journal message: ${d.reason}`);
    return d.message;
  });

let world: FakeHedera;
let kit: HostKit;
let keys: AgentKey[];
let calls: number;

async function setup(options: Parameters<typeof fakeHedera>[0] = {}) {
  world = fakeHedera(options);
  world.admit(HOST, "fleet-host");
  kit = {
    identity: hostAccount,
    hpke: await deriveHpkeKeyPair(toBytes(keccak256(toBytes("harden fleet: hpke")))),
    attestation: { document: async () => ({ v: 1, role: "fleet-host", address: HOST }) },
    version: "test",
  };
  keys = Array.from({ length: 8 }, (_, i) => agentKeyFromAccount(privateKeyToAccount(keccak256(toBytes(`harden fleet: agent ${i}`)))));
  calls = 0;
}

function newHost(launchAuth: FleetHostOptions["launchAuth"] = {}, more: Partial<FleetHostOptions> = {}): FleetHost {
  // Every contract read counted: a refused launch must cost none.
  const counting = { ...world.reads, ethCall: (call: Parameters<typeof world.reads.ethCall>[0]) => ((calls += 1), world.reads.ethCall(call)) };
  return createFleetHost({
    kit,
    launchAuth,
    reads: counting,
    hcs: world.hcs,
    evm: world.evm,
    deployments: DEPLOYMENTS,
    now: world.now,
    sleep: async () => world.advance(2),
    waitMs: { orders: 0, funding: 0 },
    createKey: () => keys.shift()!,
    ...more,
  });
}

const nowS = () => Math.floor(world.now() / 1000);
const dcaBody = (name = "dca-1") => ({ v: 1, name, template: "smart-dca-plus", ownerAccount: OWNER_ACCOUNT, vault: VAULT, vaultId: "0.0.7019502", ordersTopic: world.ordersTopic, rulesJson: world.rulesJson, aiModel: null, turnSeconds: 3600 });
const sentinelBody = (name: string, vault = VAULT) => ({ v: 1, name, template: "sentinel", ownerAccount: OWNER_ACCOUNT, vault: null, ordersTopic: "0.0.8101", rulesJson: null, aiModel: null, turnSeconds: 1800, watch: [{ name: "dca-1", account: null, vault }] });

/** Launch (signed by the owner), fund, activate and register an agent on the fake vault. */
async function start(host: FleetHost) {
  world.publishOrder(world.ordersTopic, { v: 1, type: "set-rules", rulesJson: world.rulesJson, rulesHash: rulesHash(world.rules) });
  const key = keys[0]!;
  const born = await host.launch(signedLaunch(dcaBody(), HOST, nowS()));
  const address = born.agent.address.toLowerCase() as `0x${string}`;
  world.fund(address, 25n * HBAR, "0.0.7019501");
  const active = await host.activate(address);
  world.vault.agent = address;
  return { key, address, journal: () => journalOf(world, active.agent.journalTopic) };
}

const swaps = () => world.sent.filter((s) => s.fn === "swap");
const decisions = (journal: JournalMessage[]) => journal.filter((m): m is Extract<JournalMessage, { type: "decision" }> => m.type === "decision");

async function refusal(promise: Promise<unknown>): Promise<{ code: string; status: number; message: string }> {
  try {
    await promise;
  } catch (e) {
    if (e instanceof HostError) return { code: e.code, status: e.status, message: e.message };
    throw e;
  }
  throw new Error("the launch was not refused");
}

describe("goal 6 closed: the price floor on chain", () => {
  beforeEach(async () => {
    await setup({ rules: demoRules(NOW + 7 * 86_400, { swapRoutes: FLOORED_ROUTES }) });
  });

  it("buys with a minimum output at or above the vault's floor", async () => {
    const host = newHost();
    await start(host);
    world.advance(3600);
    await host.tick();
    expect(swaps()).toHaveLength(1);
    const [amountIn, minOut, , venue] = swaps()[0]!.args as [bigint, bigint, string, number];
    expect(swaps()[0]!.outcome.status).toBe("success");
    expect(minOut).toBeGreaterThanOrEqual((amountIn * (venue === 0 ? V2_FLOOR : V1_FLOOR)) / 10n ** 18n);
  });

  it("refuses on chain a swap under the floor, whatever the host sends (a hacked host's minimum of 1)", async () => {
    const host = newHost();
    const { key } = await start(host);
    const path = DEMO_SWAP_ROUTES[0]!.path as `0x${string}`;
    // Past every host check: the agent key signs the vault call itself.
    for (const minOut of [1n, (500_000n * V2_FLOOR) / 10n ** 18n - 1n]) {
      const outcome = await world.evm.send(key, { to: VAULT, data: encodeFunctionData({ abi: AGENT_VAULT_ABI, functionName: "swap", args: [500_000n, minOut, path, 0] }), gas: 1_500_000n });
      expect(outcome).toMatchObject({ status: "reverted", revertReason: "AgentVault: minimum output too low" });
    }
    expect(world.vault.spent.get(DEPLOYMENTS.saucerUsdc.address) ?? 0n).toBe(0n);
  });

  it("skips its turns while the pools pay under the floor (no swap sent, one line a turn), and buys again once they are back and its reference caught up", async () => {
    const host = newHost();
    const { journal } = await start(host);
    // Both pools at 40 % of their rate: under the floor (50 %), V1 and V2 still agree.
    world.setPoolRates((V2_RATE * 40n) / 100n, (V1_RATE * 40n) / 100n);
    for (let i = 0; i < 3; i++) {
      world.advance(3600);
      await host.tick();
    }
    expect(swaps()).toHaveLength(0);
    const lines = decisions(journal());
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(line.decision).toBe("skip");
      expect(line.reason).toMatch(/under the vault's price floor of \d+\.\d+; nothing done/);
    }
    expect(journal().filter((m) => m.type === "refusal")).toHaveLength(0);
    // Back: the pool is first "moved" against the quotes it gave while held down (each turn quotes it),
    // then the agent buys again within a few turns.
    world.setPoolRates(V2_RATE, V1_RATE);
    let turns = 0;
    while (swaps().length === 0 && turns < 12) {
      world.advance(3600);
      await host.tick();
      turns += 1;
    }
    expect(swaps().filter((s) => s.outcome.status === "success")).toHaveLength(1);
    expect(decisions(journal())).toHaveLength(3 + turns);
  });

  it("follows a floor the owner raised while the agent runs (new rules on the orders topic)", async () => {
    const host = newHost();
    const { journal } = await start(host);
    // The owner's setSwapRoute with a higher floor, then set-rules with the new policy: 90 % of the pools.
    const raised = demoRules(NOW + 7 * 86_400, { swapRoutes: [{ ...DEMO_SWAP_ROUTES[0]!, minRate: (V2_FLOOR * 9n) / 5n }, { ...DEMO_SWAP_ROUTES[1]!, minRate: (V1_FLOOR * 9n) / 5n }] });
    world.vault.routes.clear();
    for (const r of raised.swapRoutes) world.vault.routes.set(`${r.venue === "V2" ? 0 : 1}|${r.path.toLowerCase()}`, BigInt(r.minRate ?? 0));
    world.vault.policy = rulesHash(raised);
    world.publishOrder(world.ordersTopic, { v: 1, type: "set-rules", rulesJson: canonicalRulesJson(raised), rulesHash: rulesHash(raised) });
    // The pools drop 15 %: above the old floor, under the raised one.
    world.setPoolRates((V2_RATE * 85n) / 100n, (V1_RATE * 85n) / 100n);
    world.advance(3600);
    await host.tick();
    expect(swaps()).toHaveLength(0);
    expect(decisions(journal()).at(-1)!.reason).toMatch(/under the vault's price floor/);
  });
});

describe("goal 6 closed: a pool quote at every turn", () => {
  beforeEach(async () => {
    // HBAR above its 7-day average (5.20 cents): Smart DCA+ waits, but still quotes the pools.
    await setup({ chainlinkUsd: 5_300_000n, supraUsd18: 53_000_000_000_000_000n });
  });

  it("gives a fresh agent a pool reference from its waiting turns, so a move on its first buy turn is caught", async () => {
    const host = newHost();
    const { journal } = await start(host);
    for (let i = 0; i < 3; i++) {
      world.advance(3600);
      await host.tick();
    }
    const waits = decisions(journal());
    expect(waits.map((d) => d.decision)).toEqual(["wait", "wait", "wait"]);
    // Each line says the pools' rate this turn (HBAR per USDC for the per-operation maximum).
    expect(waits[0]!.data).toMatchObject({ poolV2: "0.42380806", poolV1: "0.39469368" });
    // Its first buy turn: HBAR is cheap now, and both pools were moved 18 % just before.
    world.setChainlink(5_036_552n);
    world.setSupra(50_500_000_000_000_000n);
    world.setPoolRates((V2_RATE * 82n) / 100n, (V1_RATE * 82n) / 100n);
    world.advance(3600);
    await host.tick();
    expect(swaps()).toHaveLength(0);
    expect(decisions(journal()).at(-1)!.reason).toMatch(/pool moved 18\.\d% from its own recent quotes/);
  });
});

describe("goal 6 closed: authenticated launches", () => {
  beforeEach(async () => {
    await setup();
    world.publishOrder(world.ordersTopic, { v: 1, type: "set-rules", rulesJson: world.rulesJson, rulesHash: rulesHash(world.rules) });
  });

  it("launches when the vault owner's key signed it for this host", async () => {
    const host = newHost();
    const born = await host.launch(signedLaunch(dcaBody(), HOST, nowS()));
    expect(born.agent.phase).toBe("born");
    expect(born.agent.certificate.certificate.owner).toBe(OWNER);
  });

  it("refuses an unsigned launch before any read", async () => {
    const host = newHost();
    expect(await refusal(host.launch(dcaBody()))).toMatchObject({ code: "unauthorized", status: 401 });
    expect(calls).toBe(0);
    expect(world.keyReads.count).toBe(0);
  });

  it("refuses a launch signed by another key: one mirror read of the owner's key (then cached), no chain read", async () => {
    const host = newHost();
    const thief = PrivateKey.fromStringECDSA("7a".repeat(32));
    for (const name of ["dca-1", "dca-2", "dca-3"]) {
      expect(await refusal(host.launch(signedLaunch(dcaBody(name), HOST, nowS(), { key: thief })))).toMatchObject({ code: "unauthorized", message: expect.stringMatching(/not signed by the key of 0\.0\.7019100/) });
    }
    expect(calls).toBe(0);
    expect(world.keyReads.count).toBe(1);
  });

  it("refuses a launch signed for another host, expired, valid too long, or with a bad signature, before any read", async () => {
    const host = newHost();
    const other = "0x00000000000000000000000000000000000000aa";
    expect((await refusal(host.launch(signedLaunch(dcaBody(), other, nowS())))).message).toMatch(/another fleet host/);
    expect((await refusal(host.launch(signedLaunch(dcaBody(), HOST, nowS() - 400)))).message).toMatch(/expired/);
    expect((await refusal(host.launch(signedLaunch(dcaBody(), HOST, nowS(), { validFor: 3600 })))).message).toMatch(/too long/);
    const bad = signedLaunch(dcaBody(), HOST, nowS());
    expect((await refusal(host.launch({ ...bad, auth: { ...bad.auth, signature: "0x1234" } }))).code).toBe("bad-request");
    expect(calls).toBe(0);
    expect(world.keyReads.count).toBe(0);
  });

  it("refuses an altered body (another vault, cadence or name than the owner signed)", async () => {
    const host = newHost();
    const signed = signedLaunch(dcaBody(), HOST, nowS());
    for (const altered of [{ ...signed, vault: "0x00000000000000000000000000000000000000bb" }, { ...signed, turnSeconds: 60 }, { ...signed, name: "dca-9" }]) {
      expect((await refusal(host.launch(altered))).code).toBe("unauthorized");
    }
    expect(calls).toBe(0);
  });

  it("refuses the same signed launch a second time (a replay inside a fresh envelope), before any chain read", async () => {
    const host = newHost();
    // A launch the owner signed, refused after its signature checked (its vault is another account's).
    const foreign = "0x000000000000000000000000000000000000f0f1" as const;
    world.newVault(foreign, world.rules, "0x000000000000000000000000000000000000beef");
    const signed = signedLaunch({ ...dcaBody(), vault: foreign }, HOST, nowS());
    expect((await refusal(host.launch(signed))).code).toBe("unauthorized");
    const read = calls;
    expect(await refusal(host.launch(signed))).toMatchObject({ code: "unauthorized", message: expect.stringMatching(/already used/) });
    expect(calls).toBe(read);
  });

  it("refuses a launch the owner signed for a vault another account owns, and a Sentinel watching one", async () => {
    const host = newHost();
    const foreign = "0x000000000000000000000000000000000000f0f0" as const;
    world.newVault(foreign, world.rules, "0x000000000000000000000000000000000000beef");
    expect(await refusal(host.launch(signedLaunch({ ...dcaBody(), vault: foreign }, HOST, nowS())))).toMatchObject({ code: "unauthorized", message: expect.stringMatching(/this vault is not owned by 0\.0\.7019100/) });
    expect(await refusal(host.launch(signedLaunch(sentinelBody("sentinel-1", foreign), HOST, nowS())))).toMatchObject({ code: "unauthorized", message: expect.stringMatching(/watched vault is not owned/) });
    expect(host.slots().used).toBe(0);
  });

  it("refuses an owner whose account has a key list", async () => {
    world.ownerKeys.set(OWNER_ACCOUNT, { keyType: "other", publicKey: null, evmAddress: OWNER });
    const host = newHost();
    expect((await refusal(host.launch(signedLaunch(dcaBody(), HOST, nowS())))).message).toMatch(/key list or a threshold key/);
  });

  it("caps the live agents of one owner (3), while another owner can still launch", async () => {
    const host = newHost();
    for (const name of ["sentinel-1", "sentinel-2", "sentinel-3"]) await host.launch(signedLaunch(sentinelBody(name), HOST, nowS()));
    expect(await refusal(host.launch(signedLaunch(sentinelBody("sentinel-4"), HOST, nowS())))).toMatchObject({ code: "owner-limit", status: 409 });
    // Another owner, with a vault of its own.
    const otherKey = PrivateKey.fromStringECDSA("4c".repeat(32));
    const otherOwner = "0x0000000000000000000000000000000000c0ffee" as const;
    world.ownerKeys.set("0.0.7019200", { keyType: "ecdsa", publicKey: otherKey.publicKey.toStringRaw(), evmAddress: otherOwner });
    const theirVault = "0x000000000000000000000000000000000000c0de" as const;
    world.newVault(theirVault, world.rules, otherOwner);
    const born = await host.launch(signedLaunch({ ...sentinelBody("sentinel-1", theirVault), ownerAccount: "0.0.7019200" }, HOST, nowS(), { key: otherKey }));
    expect(born.agent.phase).toBe("born");
  });

  it("holds the owner's cap against launches sent at the same time (each launch under way keeps its place)", async () => {
    const host = newHost();
    const settled = await Promise.allSettled(["sentinel-1", "sentinel-2", "sentinel-3", "sentinel-4"].map((name) => host.launch(signedLaunch(sentinelBody(name), HOST, nowS()))));
    const outcomes = settled.map((r) => (r.status === "fulfilled" ? r.value.agent.phase : r.reason instanceof HostError ? r.reason.code : "?"));
    expect(outcomes.filter((o) => o === "born")).toHaveLength(3);
    expect(outcomes.filter((o) => o === "owner-limit")).toHaveLength(1);
    expect(host.slots().used).toBe(3);
  });

  it("holds the slots and the names against launches sent at the same time", async () => {
    const host = newHost({ maxAgentsPerOwner: 10 }, { maxAgents: 2, launchLimits: { inFlight: 10, perMinute: 20 } });
    // The same name twice (two different signed bodies): one is born.
    const same = await Promise.allSettled([1800, 1801].map((turnSeconds) => host.launch(signedLaunch({ ...sentinelBody("twin"), turnSeconds }, HOST, nowS()))));
    expect(same.map((r) => (r.status === "fulfilled" ? "born" : (r.reason as HostError).code)).sort()).toEqual(["born", "name-taken"]);
    // One slot left, three launches at once: one is born.
    const rush = await Promise.allSettled(["a", "b", "c"].map((name) => host.launch(signedLaunch(sentinelBody(name), HOST, nowS()))));
    expect(rush.map((r) => (r.status === "fulfilled" ? "born" : (r.reason as HostError).code)).sort()).toEqual(["born", "slots-full", "slots-full"]);
    expect(host.slots().used).toBe(2);
  });

  it("a refused launch gives its place back", async () => {
    const host = newHost({ maxAgentsPerOwner: 1 });
    const foreign = "0x000000000000000000000000000000000000f0f2" as const;
    world.newVault(foreign, world.rules, "0x000000000000000000000000000000000000beef");
    expect((await refusal(host.launch(signedLaunch(sentinelBody("sentinel-1", foreign), HOST, nowS())))).code).toBe("unauthorized");
    expect((await host.launch(signedLaunch(sentinelBody("sentinel-1"), HOST, nowS()))).agent.phase).toBe("born");
  });

  it("sees an owner key rotated since it was read: the new key launches, the old one stops", async () => {
    const host = newHost();
    expect((await host.launch(signedLaunch(sentinelBody("sentinel-1"), HOST, nowS()))).agent.phase).toBe("born");
    expect(world.keyReads.count).toBe(1);
    // The owner rotates the account's key (the alias, the vault's owner, stays the same).
    const rotated = PrivateKey.fromStringECDSA("6d".repeat(32));
    world.ownerKeys.set(OWNER_ACCOUNT, { keyType: "ecdsa", publicKey: rotated.publicKey.toStringRaw(), evmAddress: OWNER });
    world.advance(40);
    // The new key: refused against the cached old key, then read again once and accepted.
    expect((await host.launch(signedLaunch(sentinelBody("sentinel-2"), HOST, nowS(), { key: rotated }))).agent.phase).toBe("born");
    expect(world.keyReads.count).toBe(2);
    // The old key (rotated away, perhaps stolen) is refused at once, with no other read.
    expect(await refusal(host.launch(signedLaunch(sentinelBody("sentinel-3"), HOST, nowS())))).toMatchObject({ code: "unauthorized", message: expect.stringMatching(/not signed by the key/) });
    expect(world.keyReads.count).toBe(2);
  });

  it("keeps an owner key one minute: a key rotated away cannot launch after that", async () => {
    const host = newHost();
    expect((await host.launch(signedLaunch(sentinelBody("sentinel-1"), HOST, nowS()))).agent.phase).toBe("born");
    const rotated = PrivateKey.fromStringECDSA("6d".repeat(32));
    world.ownerKeys.set(OWNER_ACCOUNT, { keyType: "ecdsa", publicKey: rotated.publicKey.toStringRaw(), evmAddress: OWNER });
    world.advance(61);
    expect(await refusal(host.launch(signedLaunch(sentinelBody("sentinel-2"), HOST, nowS())))).toMatchObject({ code: "unauthorized" });
    expect(world.keyReads.count).toBe(2);
  });

  it("with an owner allowlist, refuses any other owner before any read", async () => {
    const host = newHost({ ownerAllowlist: ["0.0.1234"] });
    expect(await refusal(host.launch(signedLaunch(dcaBody(), HOST, nowS())))).toMatchObject({ code: "unauthorized", status: 403 });
    expect(calls).toBe(0);
    expect(world.keyReads.count).toBe(0);
    const listed = newHost({ ownerAllowlist: [OWNER_ACCOUNT] });
    expect((await listed.launch(signedLaunch(dcaBody(), HOST, nowS()))).agent.phase).toBe("born");
  });

  it("bounds the mirror reads a flood of launches from unknown accounts can cause, and reads no contract", async () => {
    const host = newHost({ keyLookupsPerMinute: 10 });
    const junk = await Promise.allSettled(
      Array.from({ length: 40 }, (_, i) => host.launch(signedLaunch({ ...dcaBody(`dca-${i + 1}`), ownerAccount: `0.0.${90_000 + i}` }, HOST, nowS(), { key: PrivateKey.fromStringECDSA((i + 16).toString(16).repeat(32).slice(0, 64)) }))),
    );
    const codes = junk.map((a) => (a.status === "rejected" && a.reason instanceof HostError ? a.reason.code : "?"));
    expect(codes.filter((c) => c === "unauthorized")).toHaveLength(10);
    expect(codes.filter((c) => c === "busy")).toHaveLength(30);
    expect(world.keyReads.count).toBe(10);
    expect(calls).toBe(0);
    // A minute later, the owner launches.
    world.advance(61);
    expect((await host.launch(signedLaunch(dcaBody(), HOST, nowS()))).agent.phase).toBe("born");
  });
});
