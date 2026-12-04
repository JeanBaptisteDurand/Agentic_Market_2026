/**
 * The admission script's EVM writes carry the gas margin (review of the rehearsal, 4/12): pointed at a
 * fake relay on 127.0.0.1 whose `eth_estimateGas` answers 38 287 (the low estimate measured on the local
 * network right after another write), each write must be sent with the margin's limit (100 000), never the
 * bare estimate. Throw-away keys; no other network (the Hedera SDK client is created, never used).
 */
import { gasOfRawTransaction, startFakeRelay, type FakeRelay } from "@am/enclave-kit/testing";
import { gasWithMargin } from "@am/enclave-kit";
import { PrivateKey } from "@hiero-ledger/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { answerValidation, createAdmissionWrites, withdrawValidation } from "../src/adapters.ts";

const ESTIMATE = 38_287n;
const REGISTRY = "0x00000000000000000000000000000000006b1a01" as const;
/** The admitted machine's address (public, not a key). */
const MACHINE_ADDRESS = "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" as const;
const relays: FakeRelay[] = [];
afterEach(async () => {
  for (const r of relays.splice(0)) await r.close();
});

async function relay(): Promise<FakeRelay> {
  const r = await startFakeRelay({ estimate: ESTIMATE });
  relays.push(r);
  return r;
}

const throwAwayKey = () => PrivateKey.generateECDSA().toStringRaw();

describe("the admission script's writes carry the gas margin", () => {
  it("admitAttested (route C)", async () => {
    const r = await relay();
    const writes = createAdmissionWrites({ rpcUrls: [r.url], enclaveRegistry: REGISTRY, operatorId: "0.0.1017", operatorKey: throwAwayKey() });
    await writes.admitRouteC({
      attested: {
        key: MACHINE_ADDRESS,
        role: "inference",
        hpkeKey: `0x${"01".repeat(32)}`,
        imageId: `0x${"02".repeat(32)}`,
        quoteHash: `0x${"03".repeat(32)}`,
        hcsTopic: 1049n,
        hcsSequence: 1n,
        expiresAt: 1_796_900_000n,
        registry: REGISTRY,
      },
      signature: `0x${"04".repeat(65)}`,
    });
    expect(r.sent).toHaveLength(1);
    expect(gasOfRawTransaction(r.sent[0]!)).toBe(gasWithMargin(ESTIMATE));
  });

  it("answerValidation and withdrawValidation", async () => {
    const r = await relay();
    const common = { rpcUrls: [r.url], enclaveRegistry: REGISTRY, operatorKey: throwAwayKey(), requestHash: `0x${"33".repeat(32)}` as const };
    await answerValidation({ ...common, role: "inference" });
    await withdrawValidation(common);
    expect(r.sent).toHaveLength(2);
    for (const raw of r.sent) expect(gasOfRawTransaction(raw)).toBe(gasWithMargin(ESTIMATE));
  });
});
