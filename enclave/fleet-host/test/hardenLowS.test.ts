/**
 * The owner's ECDSA launch signature must have a low `s` (security review 2, goal 4, "What
 * remains": "the ECDSA signature is not checked for a low s"). For every valid ECDSA signature
 * `(r, s)`, `(r, n − s)` is valid too; the host now refuses the high one itself, so one launch has
 * one signature per key, whatever the Hiero SDK's `verify` does in a later version.
 *
 * Before the fix the high-`s` form of a fresh launch was refused only because Hiero 2.x's `verify`
 * refuses it (the message said "not signed by the key"); the host had no check of its own. The test
 * names the host's own refusal, so it fails on the code before the fix.
 */
import { PrivateKey } from "@hiero-ledger/sdk";
import { deriveHpkeKeyPair } from "@am/sdk";
import { bytesToHex, hexToBytes, keccak256, toBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { beforeEach, describe, expect, it } from "vitest";
import { agentKeyFromAccount, type AgentKey } from "../src/host/agentKey.ts";
import { createFleetHost, type FleetHost } from "../src/host/fleetHost.ts";
import { ecdsaHighS, launchAuthMessage, SECP256K1_N, verifyOwnerSignature, type OwnerAccountKey } from "../src/host/launchAuth.ts";
import type { HostKit } from "../src/kit.ts";
import { DEPLOYMENTS, fakeHedera, OWNER_ACCOUNT, OWNER_KEY, signedLaunch, VAULT, type FakeHedera } from "./fakeHedera.ts";

const hostAccount = privateKeyToAccount(keccak256(toBytes("low s: host key")));
const HOST = hostAccount.address.toLowerCase();

let world: FakeHedera;
let kit: HostKit;
let keys: AgentKey[];

function newHost(): FleetHost {
  return createFleetHost({
    kit,
    launchAuth: {},
    reads: world.reads,
    hcs: world.hcs,
    evm: world.evm,
    deployments: DEPLOYMENTS,
    now: world.now,
    sleep: async () => world.advance(2),
    waitMs: { orders: 0, funding: 0 },
    createKey: () => keys.shift()!,
  });
}

const nowS = () => Math.floor(world.now() / 1000);
const sentinelBody = (name: string) => ({ v: 1, name, template: "sentinel", ownerAccount: OWNER_ACCOUNT, vault: null, ordersTopic: "0.0.8101", rulesJson: null, aiModel: null, turnSeconds: 1800, watch: [{ name: "dca-1", account: null, vault: VAULT }] });

/** The other valid form of an ECDSA signature: `(r, n − s)`. */
function flipS(signature: Hex): Hex {
  const bytes = hexToBytes(signature);
  const s = BigInt(bytesToHex(bytes.slice(32)));
  return bytesToHex(new Uint8Array([...bytes.slice(0, 32), ...hexToBytes(`0x${(SECP256K1_N - s).toString(16).padStart(64, "0")}`)]));
}

describe("a launch's ECDSA signature has a low s", () => {
  beforeEach(async () => {
    world = fakeHedera();
    world.admit(HOST, "fleet-host");
    kit = {
      identity: hostAccount,
      hpke: await deriveHpkeKeyPair(toBytes(keccak256(toBytes("low s: hpke")))),
      attestation: { document: async () => ({ v: 1, role: "fleet-host", address: HOST }) },
      version: "test",
    };
    keys = Array.from({ length: 4 }, (_, i) => agentKeyFromAccount(privateKeyToAccount(keccak256(toBytes(`low s: agent ${i}`)))));
  });

  it("the high-s form of a fresh launch is refused by the host's own check, with the reason; the low-s form is taken", async () => {
    const host = newHost();
    const signed = signedLaunch(sentinelBody("sentinel-1"), HOST, nowS());
    expect(ecdsaHighS(signed.auth.signature)).toBe(false);
    const high = { ...signed, auth: { ...signed.auth, signature: flipS(signed.auth.signature) } };
    expect(ecdsaHighS(high.auth.signature)).toBe(true);
    await expect(host.launch(high)).rejects.toMatchObject({ code: "unauthorized", message: expect.stringMatching(/high s/) });
    // the same launch with the signature as the owner made it goes through
    await expect(host.launch(signed)).resolves.toBeDefined();
  });

  it("verifyOwnerSignature refuses a high s for an ECDSA key, a zero s and an s past n; ED25519 signatures are not read as ECDSA", () => {
    const key: OwnerAccountKey = { keyType: "ecdsa", publicKey: OWNER_KEY.publicKey.toStringRaw(), evmAddress: null };
    const message = launchAuthMessage({ v: 1 }, HOST, 1);
    const low = bytesToHex(OWNER_KEY.sign(message));
    expect(verifyOwnerSignature(key, message, low)).toBe(true);
    expect(verifyOwnerSignature(key, message, flipS(low))).toBe(false);
    expect(ecdsaHighS(`${low.slice(0, 66)}${"0".repeat(64)}` as Hex)).toBe(true);
    expect(ecdsaHighS(`${low.slice(0, 66)}${SECP256K1_N.toString(16)}` as Hex)).toBe(true);
    expect(ecdsaHighS(`${low.slice(0, 66)}${(SECP256K1_N >> 1n).toString(16).padStart(64, "0")}` as Hex)).toBe(false);
    // ED25519's S is not an ECDSA s: whatever its top bit, the ED25519 signature verifies
    const ed = PrivateKey.generateED25519();
    const edKey: OwnerAccountKey = { keyType: "ed25519", publicKey: ed.publicKey.toStringRaw(), evmAddress: null };
    for (let i = 0; i < 16; i++) {
      const m = launchAuthMessage({ v: 1, i }, HOST, 1);
      expect(verifyOwnerSignature(edKey, m, bytesToHex(ed.sign(m)))).toBe(true);
    }
  });

  it("the Hiero SDK, which the MCP signs with, always gives a low s (checked on 200 signatures of fresh keys)", () => {
    for (let i = 0; i < 200; i++) {
      const key = i % 20 === 0 ? PrivateKey.generateECDSA() : OWNER_KEY;
      expect(ecdsaHighS(bytesToHex(key.sign(toBytes(`launch ${i}`))))).toBe(false);
    }
  });
});
