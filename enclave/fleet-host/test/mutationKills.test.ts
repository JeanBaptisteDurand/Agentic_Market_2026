/**
 * Tests written by the mutation lane (docs/mutation.md): each kills a mutant of a guard that
 * survived every other test of this package. The mutant's id is in the test's name.
 */
import { deriveHpkeKeyPair, rulesHash } from "@am/sdk";
import { keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { agentKeyFromAccount } from "../src/host/agentKey.ts";
import { createFleetHost, HostError } from "../src/host/fleetHost.ts";
import type { HostKit } from "../src/kit.ts";
import { DEPLOYMENTS, fakeHedera, OWNER_ACCOUNT, signedLaunch } from "./fakeHedera.ts";

const hostAccount = privateKeyToAccount(keccak256(toBytes("mutation: host key")));
const HOST = hostAccount.address.toLowerCase();

describe("a signed launch is used once, also when two copies race (launch signature)", () => {
  it("M152: a copy that passed the first check while the other was reading the owner's key is refused as used once that other is done", async () => {
    const world = fakeHedera();
    world.admit(HOST, "fleet-host");
    world.publishOrder(world.ordersTopic, { v: 1, type: "set-rules", rulesJson: world.rulesJson, rulesHash: rulesHash(world.rules) });
    const kit: HostKit = {
      identity: hostAccount,
      hpke: await deriveHpkeKeyPair(toBytes(keccak256(toBytes("mutation: hpke")))),
      attestation: { document: async () => ({ v: 1, role: "fleet-host", address: HOST }) },
      version: "test",
    };
    // the owner key's mirror reads answer when the test says so, in order
    const pending: Array<() => void> = [];
    let chainReads = 0;
    const reads = {
      ...world.reads,
      ethCall: (call: Parameters<typeof world.reads.ethCall>[0]) => ((chainReads += 1), world.reads.ethCall(call)),
      ownerKey: async (accountId: string) => {
        await new Promise<void>((resolve) => pending.push(resolve));
        return world.reads.ownerKey(accountId);
      },
    };
    const keys = Array.from({ length: 4 }, (_, i) => agentKeyFromAccount(privateKeyToAccount(keccak256(toBytes(`mutation: agent ${i}`)))));
    const host = createFleetHost({ kit, launchAuth: {}, reads, hcs: world.hcs, evm: world.evm, deployments: DEPLOYMENTS, now: world.now, sleep: async () => world.advance(2), waitMs: { orders: 0, funding: 0 }, createKey: () => keys.shift()! });

    // a launch the owner signed for a vault another account owns: refused after its signature is checked
    const foreign = "0x000000000000000000000000000000000000f0f1" as const;
    world.newVault(foreign, world.rules, "0x000000000000000000000000000000000000beef");
    const body = { v: 1, name: "dca-1", template: "smart-dca-plus", ownerAccount: OWNER_ACCOUNT, vault: foreign, vaultId: "0.0.7019502", ordersTopic: world.ordersTopic, rulesJson: world.rulesJson, aiModel: null, turnSeconds: 3600 };
    const signed = signedLaunch(body, HOST, Math.floor(world.now() / 1000));
    const outcome = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof HostError ? e : Promise.reject(e)));

    const first = outcome(host.launch(signed));
    const second = outcome(host.launch(signed));
    await expect.poll(() => pending.length).toBe(2); // both copies passed the first check and wait for the owner's key
    pending.shift()!();
    const a = await first;
    expect(a?.code).toBe("unauthorized");
    expect(a?.message).not.toMatch(/already used/); // refused for its vault, after it was marked used
    const readsBefore = chainReads;
    pending.shift()!();
    const b = await second;
    expect(b?.code).toBe("unauthorized");
    expect(b?.message).toMatch(/already used/);
    expect(chainReads).toBe(readsBefore);
  });
});
