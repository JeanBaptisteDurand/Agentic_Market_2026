/**
 * The gas margin is wired where the machines write (review of the rehearsal, 4/12): each real
 * adapter, pointed at a fake relay on 127.0.0.1 whose `eth_estimateGas` answers 38 287 (the low
 * estimate the local rehearsal measured right after another write), must send a transaction whose
 * gas limit is the margin's (100 000), never the bare estimate. Removing `gas:` from any write
 * leaves viem's own estimate (38 287) in the transaction and fails here.
 */
import { encodeAbiParameters, encodeEventTopics, type Hex } from "viem";
import { afterEach, describe, expect, it } from "vitest";
import { createRegistryOperatorOps } from "../src/admission.ts";
import { createErc8004Ops, ERC8004_IDENTITY_ABI } from "../src/erc8004.ts";
import { gasWithMargin } from "../src/gas.ts";
import { createMachineKeys } from "../src/keys.ts";
import { gasOfRawTransaction, startFakeRelay, type FakeRelay } from "../src/testing.ts";

const ESTIMATE = 38_287n;
const relays: FakeRelay[] = [];
afterEach(async () => {
  for (const r of relays.splice(0)) await r.close();
});

async function relay(logs?: (to: Hex | null) => unknown[]): Promise<FakeRelay> {
  const r = await startFakeRelay({ estimate: ESTIMATE, ...(logs ? { logs } : {}) });
  relays.push(r);
  return r;
}

const REGISTRY = "0x00000000000000000000000000000000006b1a01";

describe("every machine write carries the gas margin (not the relay's bare estimate)", () => {
  it("setOperator", async () => {
    const r = await relay();
    const keys = await createMachineKeys();
    await createRegistryOperatorOps({ keys, rpcUrls: [r.url], enclaveRegistry: REGISTRY }).setOperator("0x5b38da6a701c568545dcfcb03fcb875f56beddc4");
    expect(r.sent).toHaveLength(1);
    expect(gasOfRawTransaction(r.sent[0]!)).toBe(gasWithMargin(ESTIMATE));
    expect(r.methods).toContain("eth_estimateGas");
  });

  it("register, validationRequest, answerValidation", async () => {
    const keys = await createMachineKeys();
    // the identity registry's Registered event for this key, so register finds its id
    const r = await relay(() => [
      {
        address: "0x8004a818bfb912233c491871b3d84c89a494bd9e",
        topics: encodeEventTopics({ abi: ERC8004_IDENTITY_ABI, eventName: "Registered", args: { agentId: 7n, owner: keys.address as Hex } }),
        data: encodeAbiParameters([{ type: "string" }], ["data:,x"]),
        blockNumber: "0x10",
        blockHash: `0x${"11".repeat(32)}`,
        transactionHash: `0x${"22".repeat(32)}`,
        transactionIndex: "0x0",
        logIndex: "0x0",
        removed: false,
      },
    ]);
    const ops = createErc8004Ops({ keys, rpcUrls: [r.url] });
    expect((await ops.register("data:,x")).agentId).toBe(7n);
    await ops.requestValidation({ validator: REGISTRY, agentId: 7n, requestURI: "data:,r", requestHash: `0x${"33".repeat(32)}` });
    await ops.answerValidation({ enclaveRegistry: REGISTRY, requestHash: `0x${"33".repeat(32)}`, role: "inference" });
    expect(r.sent).toHaveLength(3);
    for (const raw of r.sent) expect(gasOfRawTransaction(raw)).toBe(gasWithMargin(ESTIMATE));
  });

  it("the margin follows a high estimate too (twice it)", async () => {
    const r = await startFakeRelay({ estimate: 994_410n });
    relays.push(r);
    const keys = await createMachineKeys();
    await createRegistryOperatorOps({ keys, rpcUrls: [r.url], enclaveRegistry: REGISTRY }).setOperator("0x5b38da6a701c568545dcfcb03fcb875f56beddc4");
    expect(gasOfRawTransaction(r.sent[0]!)).toBe(1_988_820n);
  });
});
