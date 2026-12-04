/**
 * Red team 2, goal 4: signed launches and the price floor (PR 69), attacked on the in-memory Hedera.
 *
 * Found and fixed:
 * - L1: one owner account with a key of its own (a free testnet account) filled the host's launch
 *   window for every owner: twenty launches it signed itself, each refused after it was counted (a
 *   vault that is not its own), and every other owner got `busy` for the rest of the minute, again
 *   each minute, at no cost on chain. Now one owner takes at most `perOwnerPerMinute` (5: its
 *   live-agent cap + 2) of the window's launches; its sixth is `busy` before any read, and other
 *   owners still launch.
 *
 * Held (each test is the attack, and the line that stops it):
 * - one owner's launches waiting on the chain hold at most its cap (3) of the 4 places;
 * - a malleated ECDSA signature (s → n − s) of a launch already used;
 * - an ECDSA signature for an ED25519 account and the reverse (the key type is the mirror node's);
 * - mirror-node shapes that are not one plain key (threshold or protobuf key, a DER key, a deleted
 *   account) are never verified as a single key;
 * - an account that did not exist yet when a forged launch had its key read (negative cache): the
 *   owner launches as soon as the cached answer is 30 s old;
 * - clock skew: the host takes a signature valid 1 s to 600 s ahead, nothing outside.
 */
import { PrivateKey } from "@hiero-ledger/sdk";
import { deriveHpkeKeyPair, rulesHash } from "@am/sdk";
import { bytesToHex, hexToBytes, keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { beforeEach, describe, expect, it } from "vitest";
import { agentKeyFromAccount, type AgentKey } from "../src/host/agentKey.ts";
import { createFleetHost, HostError, type FleetHost, type FleetHostOptions } from "../src/host/fleetHost.ts";
import { ownerKeyFromMirror } from "../src/host/launchAuth.ts";
import type { HostKit } from "../src/kit.ts";
import { DEPLOYMENTS, fakeHedera, OWNER_ACCOUNT, signedLaunch, VAULT, type FakeHedera } from "./fakeHedera.ts";

const hostAccount = privateKeyToAccount(keccak256(toBytes("red team 2 launch: host key")));
const HOST = hostAccount.address.toLowerCase();
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

let world: FakeHedera;
let kit: HostKit;
let keys: AgentKey[];
let calls: number;

async function setup(options: Parameters<typeof fakeHedera>[0] = {}) {
  world = fakeHedera(options);
  world.admit(HOST, "fleet-host");
  kit = {
    identity: hostAccount,
    hpke: await deriveHpkeKeyPair(toBytes(keccak256(toBytes("red team 2 launch: hpke")))),
    attestation: { document: async () => ({ v: 1, role: "fleet-host", address: HOST }) },
    version: "test",
  };
  keys = Array.from({ length: 40 }, (_, i) => agentKeyFromAccount(privateKeyToAccount(keccak256(toBytes(`red team 2 launch: agent ${i}`)))));
  calls = 0;
}

function newHost(launchAuth: FleetHostOptions["launchAuth"] = {}, more: Partial<FleetHostOptions> = {}): FleetHost {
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
const sentinelBody = (name: string, vault: `0x${string}` = VAULT, ownerAccount = OWNER_ACCOUNT) => ({ v: 1, name, template: "sentinel", ownerAccount, vault: null, ordersTopic: "0.0.8101", rulesJson: null, aiModel: null, turnSeconds: 1800, watch: [{ name: "dca-1", account: null, vault }] });

async function outcome(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "born";
  } catch (e) {
    if (e instanceof HostError) return e.code;
    throw e;
  }
}

/** A second owner (its own account, key and vault): the honest owner the attack keeps out. */
function honestOwner() {
  const key = PrivateKey.fromStringECDSA("4c".repeat(32));
  const owner = "0x0000000000000000000000000000000000c0ffee" as const;
  const account = "0.0.7019200";
  world.ownerKeys.set(account, { keyType: "ecdsa", publicKey: key.publicKey.toStringRaw(), evmAddress: owner });
  const vault = "0x000000000000000000000000000000000000c0de" as const;
  world.newVault(vault, world.rules, owner);
  return { launch: (host: FleetHost, name = "sentinel-1") => host.launch(signedLaunch(sentinelBody(name, vault, account), HOST, nowS(), { key })) };
}

describe("red team 2, goal 4 (L1): one account fills the launch window", () => {
  beforeEach(() => setup());

  it("one owner's self-signed launches, refused after they count, no longer keep every other owner busy for the minute", async () => {
    const host = newHost();
    const honest = honestOwner();
    // The attacker: an account with its own key (OWNER_ACCOUNT here), launching on a vault it does
    // not own; each launch is signed, so it passes the signature and is counted, then refused.
    const foreign = "0x000000000000000000000000000000000000f0f9" as const;
    world.newVault(foreign, world.rules, "0x000000000000000000000000000000000000beef");
    const attack: string[] = [];
    for (let i = 0; i < 20; i++) attack.push(await outcome(host.launch(signedLaunch(sentinelBody(`junk-${i}`, foreign), HOST, nowS()))));
    // Before the fix: `busy` (the window's 20 launches were all the attacker's), for the whole minute.
    expect(await outcome(honest.launch(host))).toBe("born");
    // At most 5 of them were counted (and cost reads); the rest are `busy` before any read.
    expect(attack.filter((c) => c === "unauthorized")).toHaveLength(5);
    expect(attack.filter((c) => c === "busy")).toHaveLength(15);
    // The attacker's own next minute starts again (an honest owner who retries is not locked out).
    world.advance(61);
    expect(await outcome(host.launch(signedLaunch(sentinelBody("sentinel-1"), HOST, nowS())))).toBe("born");
  });

  it("held: one owner's launches under way hold at most its cap (3) of the 4 places, so another owner still gets one", async () => {
    // Launches that wait on the chain (vaults the relay cannot read yet): each holds its place.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const host = newHost({}, { waitMs: { orders: 30_000, funding: 0 }, sleep: async () => { await gate; world.advance(2); } });
    const honest = honestOwner();
    const missing = (i: number) => `0x00000000000000000000000000000000000dead${i}` as `0x${string}`;
    const held = [0, 1, 2, 3].map((i) => outcome(host.launch(signedLaunch({ ...dcaBody(`dca-${i + 1}`), vault: missing(i) }, HOST, nowS()))));
    await new Promise((r) => setTimeout(r, 10));
    const other = outcome(honest.launch(host));
    await new Promise((r) => setTimeout(r, 10));
    release();
    expect(await other).toBe("born");
    expect(await Promise.all(held)).toEqual(["vault-not-ready", "vault-not-ready", "vault-not-ready", "owner-limit"]);
  });
});

describe("red team 2, goal 4: the signature attacks that held", () => {
  beforeEach(async () => {
    await setup();
    world.publishOrder(world.ordersTopic, { v: 1, type: "set-rules", rulesJson: world.rulesJson, rulesHash: rulesHash(world.rules) });
  });

  it("a malleated ECDSA signature (s → n − s) of a used launch is the same launch: refused as used, no read", async () => {
    const host = newHost();
    // A launch the owner signed, counted and refused (its vault is another account's): now used.
    const foreign = "0x000000000000000000000000000000000000f0f1" as const;
    world.newVault(foreign, world.rules, "0x000000000000000000000000000000000000beef");
    const signed = signedLaunch(sentinelBody("sentinel-1", foreign), HOST, nowS());
    expect(await outcome(host.launch(signed))).toBe("unauthorized");
    const sig = hexToBytes(signed.auth.signature);
    const s = BigInt(bytesToHex(sig.slice(32)));
    const malleated = bytesToHex(new Uint8Array([...sig.slice(0, 32), ...hexToBytes(`0x${(SECP256K1_N - s).toString(16).padStart(64, "0")}`)]));
    const read = calls;
    const replay = { ...signed, auth: { ...signed.auth, signature: malleated } };
    await expect(host.launch(replay)).rejects.toMatchObject({ code: "unauthorized", message: expect.stringMatching(/already used/) });
    expect(calls).toBe(read);
  });

  it("the key type is the mirror node's: an ED25519 signature for an ECDSA account, and the reverse, are refused", async () => {
    const host = newHost();
    const ed = PrivateKey.generateED25519();
    await expect(host.launch(signedLaunch(sentinelBody("sentinel-1"), HOST, nowS(), { key: ed }))).rejects.toMatchObject({ code: "unauthorized" });
    // An ED25519 account (long-zero owner) and an ECDSA signature over the same bytes.
    const edAccount = "0.0.7019300";
    const edOwner = "0x00000000000000000000000000000000006b1b24" as const;
    world.ownerKeys.set(edAccount, { keyType: "ed25519", publicKey: ed.publicKey.toStringRaw(), evmAddress: edOwner });
    const edVault = "0x000000000000000000000000000000000000ed01" as const;
    world.newVault(edVault, world.rules, edOwner);
    const body = sentinelBody("sentinel-1", edVault, edAccount);
    await expect(host.launch(signedLaunch(body, HOST, nowS(), { key: PrivateKey.fromStringECDSA("5e".repeat(32)) }))).rejects.toMatchObject({ code: "unauthorized" });
    expect(await outcome(host.launch(signedLaunch(body, HOST, nowS(), { key: ed })))).toBe("born");
  });

  it("mirror-node keys that are not one plain key are never verified as one", () => {
    const ecdsa = PrivateKey.fromStringECDSA("5e".repeat(32)).publicKey;
    expect(ownerKeyFromMirror({ key: { _type: "ProtobufEncoded", key: "2a0408011200" } })?.keyType).toBe("other");
    expect(ownerKeyFromMirror({ key: { _type: "ECDSA_SECP256K1", key: ecdsa.toStringDer() } })?.keyType).toBe("other");
    expect(ownerKeyFromMirror({ key: { _type: "ED25519", key: `${"ab".repeat(32)}00` } })?.keyType).toBe("other");
    expect(ownerKeyFromMirror({ key: null })?.keyType).toBe("other");
    expect(ownerKeyFromMirror({ deleted: true, key: { _type: "ECDSA_SECP256K1", key: ecdsa.toStringRaw() } })).toBeNull();
  });

  it("an account whose missing key was cached by a forged launch launches once that answer is 30 s old", async () => {
    const host = newHost();
    const late = PrivateKey.fromStringECDSA("3d".repeat(32));
    const account = "0.0.7019400";
    const owner = "0x0000000000000000000000000000000000faced0" as const;
    const vault = "0x000000000000000000000000000000000000fa01" as const;
    world.newVault(vault, world.rules, owner);
    const body = (name: string) => sentinelBody(name, vault, account);
    // A forged launch names the account before it exists: "does not exist" is cached.
    await expect(host.launch(signedLaunch(body("x"), HOST, nowS(), { key: late }))).rejects.toMatchObject({ message: expect.stringMatching(/does not exist/) });
    world.ownerKeys.set(account, { keyType: "ecdsa", publicKey: late.publicKey.toStringRaw(), evmAddress: owner });
    world.advance(31);
    expect(await outcome(host.launch(signedLaunch(body("sentinel-1"), HOST, nowS(), { key: late })))).toBe("born");
  });

  it("clock skew: a signature valid 1 s or 600 s ahead is taken, 0 s or 601 s is not", async () => {
    const host = newHost({ maxAgentsPerOwner: 3 });
    expect(await outcome(host.launch(signedLaunch(sentinelBody("sentinel-1"), HOST, nowS(), { validFor: 1 })))).toBe("born");
    expect(await outcome(host.launch(signedLaunch(sentinelBody("sentinel-2"), HOST, nowS(), { validFor: 600 })))).toBe("born");
    await expect(host.launch(signedLaunch(sentinelBody("sentinel-3"), HOST, nowS(), { validFor: 0 }))).rejects.toMatchObject({ message: expect.stringMatching(/expired/) });
    await expect(host.launch(signedLaunch(sentinelBody("sentinel-3"), HOST, nowS(), { validFor: 601 }))).rejects.toMatchObject({ message: expect.stringMatching(/too long/) });
  });
});
