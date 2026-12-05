/**
 * The owner's transactions carry a max fee that testnet's real fees fit under (December 5, 2026:
 * `fleet_launch` stopped at its allowance step with `INSUFFICIENT_TX_FEE` under the SDK's 2 HBAR).
 * Offline: the transactions are only frozen, never sent.
 */
import { AccountAllowanceApproveTransaction, AccountId, ContractExecuteTransaction, Hbar, PrivateKey, TokenAssociateTransaction, TopicCreateTransaction, TransferTransaction } from "@hiero-ledger/sdk";
import { describe, expect, it } from "vitest";
import { OWNER_MAX_TRANSACTION_FEE_HBAR, ownerTestnetClient } from "../ownerChain.ts";

const OWNER = "0.0.7019310";
/** Measured on testnet on December 5, 2026: one token association (an allowance costs about the same). */
const MEASURED_ASSOCIATION_TINYBARS = 106_000_000n;

describe("the owner chain's fee cap", () => {
  it("caps every owner transaction at 10 HBAR, well above an allowance or an association", () => {
    expect(OWNER_MAX_TRANSACTION_FEE_HBAR).toBe(10);
    const client = ownerTestnetClient(OWNER, PrivateKey.generateECDSA());
    try {
      const cap = BigInt(new Hbar(OWNER_MAX_TRANSACTION_FEE_HBAR).toTinybars().toString());
      expect(cap).toBeGreaterThanOrEqual(5n * MEASURED_ASSOCIATION_TINYBARS);
      const frozen = [
        new AccountAllowanceApproveTransaction().approveTokenAllowance("0.0.429274", OWNER, "0.0.7019400", 1_000_000),
        new ContractExecuteTransaction().setContractId("0.0.7019400").setGas(400_000),
        new TokenAssociateTransaction().setAccountId(OWNER).setTokenIds(["0.0.429274"]),
        new TopicCreateTransaction().setTopicMemo("orders-test"),
        new TransferTransaction().addHbarTransfer(OWNER, Hbar.fromTinybars(-1)).addHbarTransfer(AccountId.fromString("0.0.98"), Hbar.fromTinybars(1)),
      ].map((tx) => tx.freezeWith(client));
      // the SDK defaults were 2, 2, 5, 25 and 1 HBAR: the client's cap now applies to each
      for (const tx of frozen) expect(BigInt(tx.maxTransactionFee!.toTinybars().toString())).toBe(cap);
    } finally {
      client.close();
    }
  });

  it("is a cap, not a fee: a transaction that names its own max fee keeps it", () => {
    const client = ownerTestnetClient(OWNER, PrivateKey.generateECDSA());
    try {
      const tx = new TransferTransaction().addHbarTransfer(OWNER, Hbar.fromTinybars(-1)).addHbarTransfer(AccountId.fromString("0.0.98"), Hbar.fromTinybars(1)).setMaxTransactionFee(new Hbar(1)).freezeWith(client);
      expect(tx.maxTransactionFee!.toTinybars().toString()).toBe("100000000");
    } finally {
      client.close();
    }
  });
});
