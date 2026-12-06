/**
 * A launch from a browser wallet (JB, 5/12): the owner signs with EIP-191 (`personal_sign`), and its
 * orders are posted by our launch relay on a topic the relay created, each one signed by the owner
 * (`host/launchAuth.ts`, `host/orderAuth.ts`, docs/contracts/fleet-host-api.md). On the in-memory
 * Hedera: the two launch schemes and their refusals, the relayed orders and theirs, and today's path
 * unchanged.
 */
import { PrivateKey } from "@hiero-ledger/sdk";
import { canonicalJsonBytes, deriveHpkeKeyPair, rulesHash, toLongZeroAddress } from "@am/sdk";
import { bytesToHex, keccak256, toBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { beforeEach, describe, expect, it } from "vitest";
import { agentKeyFromAccount, type AgentKey } from "../src/host/agentKey.ts";
import { createFleetHost, HostError, type FleetHost } from "../src/host/fleetHost.ts";
import { ecdsaKeyAddress, launchAuthMessage, LaunchAuthSchema } from "../src/host/launchAuth.ts";
import { checkRelayedOrder, ORDER_AUTH_DOMAIN, orderAuthMessage } from "../src/host/orderAuth.ts";
import type { HostKit } from "../src/kit.ts";
import { DEPLOYMENTS, fakeHedera, OWNER_ACCOUNT, signedLaunch, VAULT, type FakeHedera } from "./fakeHedera.ts";

const HBAR = 100_000_000n;
const hostAccount = privateKeyToAccount(keccak256(toBytes("browser launch: host key")));
const HOST = hostAccount.address.toLowerCase();

/** The browser owner: one secp256k1 key, in MetaMask (viem) and as Hedera shows it (Hiero). */
const WALLET_KEY = keccak256(toBytes("browser launch: owner wallet"));
const wallet = privateKeyToAccount(WALLET_KEY);
const WALLET = wallet.address.toLowerCase() as `0x${string}`;
const WALLET_HIERO = PrivateKey.fromStringECDSA(WALLET_KEY.slice(2));
const WALLET_ACCOUNT = "0.0.7020100";
const WALLET_VAULT = "0x000000000000000000000000000000000000b10b" as const;
const RELAY_TOPIC = "0.0.8500";
const stranger = privateKeyToAccount(keccak256(toBytes("browser launch: someone else")));

let world: FakeHedera;
let kit: HostKit;
let keys: AgentKey[];
let consensus = 0;

function newHost(over: Partial<Parameters<typeof createFleetHost>[0]> = {}): FleetHost {
  return createFleetHost({
    kit,
    reads: world.reads,
    hcs: world.hcs,
    evm: world.evm,
    deployments: DEPLOYMENTS,
    now: world.now,
    sleep: async () => world.advance(2),
    waitMs: { orders: 0, funding: 0 },
    createKey: () => keys.shift()!,
    ...over,
  });
}

const nowS = () => Math.floor(world.now() / 1000);

/** A message posted on a topic as it is (the relay's submit key: the host does not care who posts). */
function post(topic: string, bytes: Uint8Array): void {
  const list = world.topics.get(topic) ?? [];
  world.topics.set(topic, list);
  list.push({ sequenceNumber: list.length + 1, consensusTimestamp: `${nowS()}.${String(++consensus).padStart(9, "0")}`, payer: "0.0.6001", bytes } as never);
}

let nonceCounter = 0;
/** An order with the owner's EIP-191 signature, as the relay posts it. */
async function signedOrder(order: Record<string, unknown>, options: { signer?: typeof wallet; topic?: string; expiresAt?: number; nonce?: string } = {}): Promise<Uint8Array> {
  const nonce = options.nonce ?? `0x${(++nonceCounter).toString(16).padStart(32, "0")}`;
  const expiresAt = options.expiresAt ?? nowS() + 600;
  const signature = await (options.signer ?? wallet).signMessage({ message: { raw: orderAuthMessage(options.topic ?? RELAY_TOPIC, nonce, expiresAt, order) } });
  return canonicalJsonBytes({ ...order, ownerSig: { v: 1, nonce, expiresAt, signature } });
}

const setRules = () => ({ v: 1, type: "set-rules", rulesJson: world.rulesJson, rulesHash: rulesHash(world.rules) });

const browserBody = (overrides: Record<string, unknown> = {}) => ({
  v: 1,
  name: "dca-1",
  template: "smart-dca-plus",
  ownerAccount: WALLET_ACCOUNT,
  vault: WALLET_VAULT,
  vaultId: null,
  ordersTopic: RELAY_TOPIC,
  ordersSigned: true,
  rulesJson: world.rulesJson,
  aiModel: null,
  turnSeconds: 3600,
  ...overrides,
});

/** The launch as the browser library sends it: `personal_sign` of the canonical bytes. */
async function eip191Launch(body: Record<string, unknown>, options: { signer?: typeof wallet; validFor?: number; host?: string } = {}) {
  const expiresAt = nowS() + (options.validFor ?? 300);
  const host = options.host ?? HOST;
  const signature = await (options.signer ?? wallet).signMessage({ message: { raw: launchAuthMessage(body, host, expiresAt) } });
  return { ...body, auth: { v: 1, scheme: "eip191", host, expiresAt, signature } };
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "born";
  } catch (e) {
    if (e instanceof HostError) return e.code;
    throw e;
  }
}

beforeEach(async () => {
  world = fakeHedera();
  world.admit(HOST, "fleet-host");
  kit = {
    identity: hostAccount,
    hpke: await deriveHpkeKeyPair(toBytes(keccak256(toBytes("browser launch: hpke")))),
    attestation: { document: async () => ({ v: 1, role: "fleet-host", address: HOST }) },
    version: "test",
  };
  keys = Array.from({ length: 10 }, (_, i) => agentKeyFromAccount(privateKeyToAccount(keccak256(toBytes(`browser launch: agent ${i}`)))));
  // An ECDSA account whose alias is the wallet's address, and the vault it created from MetaMask.
  world.ownerKeys.set(WALLET_ACCOUNT, { keyType: "ecdsa", publicKey: WALLET_HIERO.publicKey.toStringRaw(), evmAddress: WALLET });
  world.newVault(WALLET_VAULT, world.rules, WALLET);
  world.topics.set(RELAY_TOPIC, []);
  consensus = 0;
});

describe("the launch's EIP-191 signature (a browser wallet)", () => {
  it("the schema takes 65 bytes for eip191 and 64 for the raw scheme, nothing else", () => {
    const base = { v: 1, host: HOST, expiresAt: 1 };
    expect(LaunchAuthSchema.safeParse({ ...base, scheme: "eip191", signature: `0x${"11".repeat(65)}` }).success).toBe(true);
    expect(LaunchAuthSchema.safeParse({ ...base, scheme: "eip191", signature: `0x${"11".repeat(64)}` }).success).toBe(false);
    expect(LaunchAuthSchema.safeParse({ ...base, signature: `0x${"11".repeat(64)}` }).success).toBe(true);
    expect(LaunchAuthSchema.safeParse({ ...base, signature: `0x${"11".repeat(65)}` }).success).toBe(false);
    expect(LaunchAuthSchema.safeParse({ ...base, scheme: "hedera", signature: `0x${"11".repeat(64)}` }).success).toBe(true);
  });

  it("an ECDSA account's key gives the wallet's address (Hiero and viem agree)", () => {
    expect(ecdsaKeyAddress({ keyType: "ecdsa", publicKey: WALLET_HIERO.publicKey.toStringRaw(), evmAddress: null })).toBe(WALLET);
    expect(ecdsaKeyAddress({ keyType: "ed25519", publicKey: "aa".repeat(32), evmAddress: null })).toBeNull();
  });

  it("is born: a personal_sign by the account's wallet, on a relay topic whose first owner-signed order is set-rules", async () => {
    post(RELAY_TOPIC, await signedOrder(setRules()));
    const host = newHost();
    const born = await host.launch(await eip191Launch(browserBody()));
    expect(born.agent.certificate.certificate.owner).toBe(WALLET);
    expect(born.agent.certificate.certificate.vault).toBe(WALLET_VAULT);
  });

  it("refuses a signature by another wallet, an expired one, one for another host, and the same signed launch twice", async () => {
    post(RELAY_TOPIC, await signedOrder(setRules()));
    const host = newHost();
    expect(await code(host.launch(await eip191Launch(browserBody(), { signer: stranger })))).toBe("unauthorized");
    expect(await code(host.launch(await eip191Launch(browserBody(), { validFor: -1 })))).toBe("unauthorized");
    expect(await code(host.launch(await eip191Launch(browserBody(), { validFor: 3600 })))).toBe("unauthorized");
    expect(await code(host.launch(await eip191Launch(browserBody(), { host: stranger.address.toLowerCase() })))).toBe("unauthorized");
    expect(await code(host.launch(await eip191Launch(browserBody())))).toBe("born");
  });

  it("refuses the same signed launch twice (one use, even after the first one failed later)", async () => {
    const host = newHost();
    const once = await eip191Launch(browserBody());
    expect(await code(host.launch(once))).toBe("orders-not-ready");
    post(RELAY_TOPIC, await signedOrder(setRules()));
    expect(await code(host.launch(once))).toBe("unauthorized");
    world.advance(1); // a new signature (another expiry): a new message
    expect(await code(host.launch(await eip191Launch(browserBody())))).toBe("born");
  });

  it("refuses a body changed after it was signed (the relay cannot turn ordersSigned off)", async () => {
    post(RELAY_TOPIC, await signedOrder(setRules()));
    const signed = await eip191Launch(browserBody());
    expect(await code(newHost().launch({ ...signed, ordersSigned: false }))).toBe("unauthorized");
  });

  it("refuses an ED25519 account, and an ECDSA account whose key was rotated (its alias stays, its key does not)", async () => {
    post(RELAY_TOPIC, await signedOrder(setRules()));
    const host = newHost();
    world.ownerKeys.set(WALLET_ACCOUNT, { keyType: "ed25519", publicKey: "ab".repeat(32), evmAddress: WALLET });
    expect(await code(host.launch(await eip191Launch(browserBody())))).toBe("unauthorized");
    world.advance(120); // past the key cache
    const rotated = PrivateKey.fromStringECDSA("77".repeat(32));
    world.ownerKeys.set(WALLET_ACCOUNT, { keyType: "ecdsa", publicKey: rotated.publicKey.toStringRaw(), evmAddress: WALLET });
    expect(await code(host.launch(await eip191Launch(browserBody())))).toBe("unauthorized");
  });

  it("refuses a vault the wallet does not own, even well signed", async () => {
    post(RELAY_TOPIC, await signedOrder(setRules()));
    expect(await code(newHost().launch(await eip191Launch(browserBody({ vault: VAULT }))))).toBe("unauthorized");
  });

  it("the raw (MCP) signature still works next to it", async () => {
    world.publishOrder(world.ordersTopic, setRules() as never);
    const body = { v: 1, name: "dca-2", template: "smart-dca-plus", ownerAccount: OWNER_ACCOUNT, vault: VAULT, vaultId: "0.0.7019502", ordersTopic: world.ordersTopic, rulesJson: world.rulesJson, aiModel: null, turnSeconds: 3600 };
    expect(await code(newHost().launch(signedLaunch(body, HOST, nowS())))).toBe("born");
  });
});

describe("relayed orders signed by the owner", () => {
  async function active(host: FleetHost) {
    const born = await host.launch(await eip191Launch(browserBody()));
    world.fund(born.agent.address, 25n * HBAR, "0.0.7020101");
    await host.activate(born.agent.address);
    // The browser registers it right after (an unregistered agent stops after 30 minutes).
    world.vaults.get(WALLET_VAULT)!.agent = born.agent.address.toLowerCase() as `0x${string}`;
    return born.agent.address.toLowerCase();
  }
  const turn = async (host: FleetHost) => {
    world.advance(3600);
    await host.tick();
  };

  it("an EIP-191 launch waits for a signed set-rules: unsigned rules on the relay topic do not count, junk before the signed one is skipped", async () => {
    world.topics.get(RELAY_TOPIC)!.push({ sequenceNumber: 1, consensusTimestamp: `${nowS()}.000000001`, payer: "0.0.6001", bytes: canonicalJsonBytes(setRules()) } as never);
    expect(await code(newHost().launch(await eip191Launch(browserBody())))).toBe("orders-not-ready");
    post(RELAY_TOPIC, await signedOrder(setRules(), { signer: stranger }));
    expect(await code(newHost().launch(await eip191Launch(browserBody())))).toBe("orders-not-ready");
    post(RELAY_TOPIC, await signedOrder(setRules()));
    expect(await code(newHost().launch(await eip191Launch(browserBody())))).toBe("born");
  });

  it("a signed pause applies; unsigned, foreign-signed, expired and replayed orders are ignored", async () => {
    post(RELAY_TOPIC, await signedOrder(setRules()));
    const host = newHost();
    const address = await active(host);
    // Unsigned: the relay posting on its own topic.
    post(RELAY_TOPIC, canonicalJsonBytes({ v: 1, type: "pause" }));
    // Signed by someone else, and signed for another topic.
    post(RELAY_TOPIC, await signedOrder({ v: 1, type: "pause" }, { signer: stranger }));
    post(RELAY_TOPIC, await signedOrder({ v: 1, type: "pause" }, { topic: "0.0.8501" }));
    // Expired before it reached consensus, and valid for too long.
    post(RELAY_TOPIC, await signedOrder({ v: 1, type: "pause" }, { expiresAt: nowS() - 1 }));
    post(RELAY_TOPIC, await signedOrder({ v: 1, type: "pause" }, { expiresAt: nowS() + 7200 }));
    await turn(host);
    expect(host.status(address).pausedByOrder).toBe(false);

    const pause = await signedOrder({ v: 1, type: "pause" });
    post(RELAY_TOPIC, pause);
    await turn(host);
    expect(host.status(address).pausedByOrder).toBe(true);
    post(RELAY_TOPIC, await signedOrder({ v: 1, type: "resume" }));
    await turn(host);
    expect(host.status(address).pausedByOrder).toBe(false);
    // The same signed pause posted again (same nonce): ignored.
    post(RELAY_TOPIC, pause);
    await turn(host);
    expect(host.status(address).pausedByOrder).toBe(false);
  });

  it("a signed stop stops the agent", async () => {
    post(RELAY_TOPIC, await signedOrder(setRules()));
    const host = newHost();
    const address = await active(host);
    post(RELAY_TOPIC, await signedOrder({ v: 1, type: "stop", zeroAllowances: true }));
    await turn(host);
    expect(host.status(address).phase).toBe("stopped");
  });

  it("a raw-signed launch may ask for signed orders too (ordersSigned: true)", async () => {
    world.topics.set("0.0.8600", []);
    const sign = async (o: Record<string, unknown>) => {
      const nonce = `0x${(++nonceCounter).toString(16).padStart(32, "0")}`;
      const expiresAt = nowS() + 600;
      // The vault owner of the fake world is OWNER (an address without a key here): sign as the wallet,
      // and give the wallet's vault to the MCP account instead.
      const signature = await wallet.signMessage({ message: { raw: orderAuthMessage("0.0.8600", nonce, expiresAt, o) } });
      return canonicalJsonBytes({ ...o, ownerSig: { v: 1, nonce, expiresAt, signature } });
    };
    world.ownerKeys.set(OWNER_ACCOUNT, { keyType: "ecdsa", publicKey: WALLET_HIERO.publicKey.toStringRaw(), evmAddress: WALLET });
    post("0.0.8600", canonicalJsonBytes(setRules()));
    const body = { ...browserBody({ ownerAccount: OWNER_ACCOUNT, ordersTopic: "0.0.8600" }) };
    const raw = (b: Record<string, unknown>) => {
      const expiresAt = nowS() + 300;
      const signature = bytesToHex(WALLET_HIERO.sign(launchAuthMessage(b, HOST, expiresAt))) as Hex;
      return { ...b, auth: { v: 1, host: HOST, expiresAt, signature } };
    };
    expect(await code(newHost().launch(raw(body)))).toBe("orders-not-ready");
    post("0.0.8600", await sign(setRules()));
    expect(await code(newHost().launch(raw(body)))).toBe("born");
  });

  it("today's path is unchanged: on an owner's own topic, unsigned orders apply and ownerSig is not read", async () => {
    world.publishOrder(world.ordersTopic, setRules() as never);
    const host = newHost();
    const body = { v: 1, name: "dca-3", template: "smart-dca-plus", ownerAccount: OWNER_ACCOUNT, vault: VAULT, vaultId: "0.0.7019502", ordersTopic: world.ordersTopic, rulesJson: world.rulesJson, aiModel: null, turnSeconds: 3600 };
    const born = await host.launch(signedLaunch(body, HOST, nowS()));
    world.fund(born.agent.address, 25n * HBAR, "0.0.7019501");
    await host.activate(born.agent.address);
    // A pause with a garbage ownerSig: the schema strips it; the owner's own topic needs none.
    post(world.ordersTopic, canonicalJsonBytes({ v: 1, type: "pause", ownerSig: { v: 1, nonce: "0x00", expiresAt: 1, signature: "0x00" } }));
    world.advance(3600);
    await host.tick();
    expect(host.status(born.agent.address).pausedByOrder).toBe(true);
  });
});

describe("checkRelayedOrder", () => {
  it("names each refusal", async () => {
    const ctx = () => ({ ordersTopic: RELAY_TOPIC, owner: WALLET, consensusTimestamp: `${nowS()}.000000001`, seen: new Set<string>() });
    expect(await checkRelayedOrder(new TextEncoder().encode("{"), ctx())).toEqual({ ok: false, reason: "not-json" });
    expect(await checkRelayedOrder(canonicalJsonBytes({ v: 1, type: "pause" }), ctx())).toEqual({ ok: false, reason: "unsigned" });
    expect(await checkRelayedOrder(await signedOrder({ v: 1, type: "launch-the-missiles" }), ctx())).toEqual({ ok: false, reason: "bad-order" });
    expect(await checkRelayedOrder(await signedOrder({ v: 1, type: "pause" }, { signer: stranger }), ctx())).toEqual({ ok: false, reason: "bad-signature" });
    expect(await checkRelayedOrder(await signedOrder({ v: 1, type: "pause" }, { expiresAt: nowS() - 5 }), ctx())).toEqual({ ok: false, reason: "expired" });
    const ok = await checkRelayedOrder(await signedOrder({ v: 1, type: "pause" }, { nonce: `0x${"ab".repeat(16)}` }), ctx());
    expect(ok).toMatchObject({ ok: true, nonce: `0x${"ab".repeat(16)}`, order: { type: "pause" } });
    expect(await checkRelayedOrder(await signedOrder({ v: 1, type: "pause" }, { nonce: `0x${"ab".repeat(16)}` }), { ...ctx(), seen: new Set([`0x${"ab".repeat(16)}`]) })).toEqual({ ok: false, reason: "replayed" });
  });

  it("pins the signed bytes (the relay and the browser library build the same ones)", () => {
    const bytes = orderAuthMessage("0.0.8500", `0x${"01".repeat(16)}`, 1796320200, { v: 1, type: "pause" });
    expect(new TextDecoder().decode(bytes)).toBe(`{"domain":"${ORDER_AUTH_DOMAIN}","expiresAt":1796320200,"nonce":"0x${"01".repeat(16)}","order":{"type":"pause","v":1},"ordersTopic":"0.0.8500"}`);
  });
});

describe("the open host (review of PR #130, 6/12)", () => {
  it("one live agent per owner outside the team, slots kept for the team, and each owner's room before any wallet step", async () => {
    post(RELAY_TOPIC, await signedOrder(setRules()));
    world.publishOrder(world.ordersTopic, setRules() as never);
    const host = newHost({ maxAgents: 3, launchAuth: { maxAgentsPerOpenOwner: 1, reservedTeamSlots: 1, teamOwners: [OWNER_ACCOUNT] } });
    expect(host.room(WALLET_ACCOUNT)).toEqual({ canLaunch: true, code: null, reason: null });
    expect(await code(host.launch(await eip191Launch(browserBody())))).toBe("born");
    // The visitor's second agent is refused before any read; its room says so first.
    expect(host.room(WALLET_ACCOUNT)).toMatchObject({ canLaunch: false, code: "owner-limit" });
    expect(await code(host.launch(await eip191Launch(browserBody({ name: "dca-2" }))))).toBe("owner-limit");
    expect(host.slots()).toEqual({ used: 1, max: 3, free: 2, open: { slots: 2, free: 1, perOwner: 1 } });
    // A team account keeps its own cap and may take the reserved slot.
    const team = { v: 1, name: "dca-9", template: "smart-dca-plus", ownerAccount: OWNER_ACCOUNT, vault: VAULT, vaultId: "0.0.7019502", ordersTopic: world.ordersTopic, rulesJson: world.rulesJson, aiModel: null, turnSeconds: 3600 };
    expect(await code(host.launch(signedLaunch(team, HOST, nowS())))).toBe("born");
    // The open slots are taken (2 of 3): any other owner is refused, with the reason; the team still has room.
    const other = host.room("0.0.9999");
    expect(other).toMatchObject({ canLaunch: false, code: "slots-full" });
    expect(other.reason).toMatch(/open to any owner are taken \(1 more are kept for the team\)/);
    expect(host.room(OWNER_ACCOUNT).canLaunch).toBe(true);
    expect(host.slots().open).toEqual({ slots: 2, free: 0, perOwner: 1 });
  });

  it("an unfunded born agent frees its slot after 10 minutes, not 30", async () => {
    post(RELAY_TOPIC, await signedOrder(setRules()));
    const host = newHost({ launchAuth: { maxAgentsPerOpenOwner: 1 } });
    const born = await host.launch(await eip191Launch(browserBody()));
    expect(Date.parse(born.agent.activateBefore) - world.now()).toBe(10 * 60 * 1000);
    expect(host.room(WALLET_ACCOUNT).canLaunch).toBe(false);
    world.advance(10 * 60 + 1);
    expect(host.room(WALLET_ACCOUNT).canLaunch).toBe(true);
  });

  it("relayed orders on a vault owned by the account's long-zero address: refused at once (400), not after waiting for set-rules", async () => {
    const longZero = toLongZeroAddress(WALLET_ACCOUNT).toLowerCase() as `0x${string}`;
    const vault = "0x000000000000000000000000000000000000b10c" as const;
    world.newVault(vault, world.rules, longZero);
    let waits = 0;
    const host = newHost({ waitMs: { orders: 30_000, funding: 0 }, sleep: async () => { waits++; world.advance(2); } });
    expect(await code(host.launch(await eip191Launch(browserBody({ vault }))))).toBe("bad-request");
    expect(waits).toBe(0);
  });
});
