/**
 * The machine's own transactions carry a max fee its dearest one (the Circle USDC association,
 * ≈ 1.06 HBAR on testnet on December 5, 2026) fits under with margin. Offline: frozen, never sent.
 */
import { HEDERA_TESTNET_EXTERNAL } from "@am/sdk";
import { PrivateKey, TokenAssociateTransaction, TopicCreateTransaction, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import { describe, expect, it } from "vitest";
import { MACHINE_FUNDING_MIN_TINYBARS, MACHINE_MAX_TRANSACTION_FEE_TINYBARS, machineTestnetClient } from "../src/hedera.ts";

const MACHINE = "0.0.7019500";
const MEASURED_ASSOCIATION_TINYBARS = 106_000_000;

describe("the machine's fee cap", () => {
  it("is 5 HBAR: over four times the measured association, a fifth of the operator's funding", () => {
    expect(MACHINE_MAX_TRANSACTION_FEE_TINYBARS).toBe(500_000_000);
    expect(MACHINE_MAX_TRANSACTION_FEE_TINYBARS).toBeGreaterThanOrEqual(4 * MEASURED_ASSOCIATION_TINYBARS);
    expect(BigInt(MACHINE_MAX_TRANSACTION_FEE_TINYBARS) * 5n).toBeLessThanOrEqual(MACHINE_FUNDING_MIN_TINYBARS);
  });

  it("applies to the association, the ledger topic and its messages", () => {
    const client = machineTestnetClient(MACHINE, PrivateKey.generateECDSA());
    try {
      const txs = [
        new TokenAssociateTransaction().setAccountId(MACHINE).setTokenIds([HEDERA_TESTNET_EXTERNAL.usdc.tokenId]),
        new TopicCreateTransaction().setTopicMemo("ledger-test"),
        new TopicMessageSubmitTransaction().setTopicId("0.0.7019501").setMessage("x"),
      ].map((tx) => tx.freezeWith(client));
      for (const tx of txs) expect(tx.maxTransactionFee!.toTinybars().toNumber()).toBe(MACHINE_MAX_TRANSACTION_FEE_TINYBARS);
    } finally {
      client.close();
    }
  });

  it("takes a lower cap when a caller names one", () => {
    const client = machineTestnetClient(MACHINE, PrivateKey.generateECDSA(), 100_000_000);
    try {
      expect(new TopicCreateTransaction().freezeWith(client).maxTransactionFee!.toTinybars().toNumber()).toBe(100_000_000);
    } finally {
      client.close();
    }
  });
});
