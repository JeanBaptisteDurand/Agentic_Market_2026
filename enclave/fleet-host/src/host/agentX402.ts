/**
 * The agent's x402 signer (`ClientHederaSigner` of `@x402/hedera`, `exact` scheme): the same
 * partially signed transfer the library's own signer builds (a `TransferTransaction` of the token
 * from the agent to `payTo`, its transaction id generated for the facilitator's `feePayer`, which
 * adds its signature and submits it), but signed with `signWith` by the agent key's in-memory
 * signing function: the private key never leaves `AgentKey`, where the library's signer would need
 * the raw key (`PrivateKey`).
 *
 * Only a token can be paid (Circle USDC: the payer's hook refuses any other asset first), only on
 * Hedera testnet.
 */
import { AccountId, Client, PublicKey, TokenId, TransactionId, TransferTransaction } from "@hiero-ledger/sdk";
import type { X402Requirements, X402Signer } from "@am/cli/gateway-client";
import { hexToBytes } from "viem";
import type { AgentKey } from "./agentKey.ts";

export const X402_TESTNET = "hedera:testnet";

export type AgentX402SignerOptions = {
  /**
   * The nodes the transfer is built for. Default: the testnet nodes the Hedera SDK picks
   * (`Client.forTestnet()`, as the library's signer does). Tests pass fixed ones (no client at all).
   */
  nodeAccountIds?: string[];
};

export function createAgentX402Signer(agent: AgentKey, accountId: string, options: AgentX402SignerOptions = {}): X402Signer {
  const payer = AccountId.fromString(accountId);
  const publicKey = PublicKey.fromBytesECDSA(hexToBytes(agent.publicKeyCompressed));
  return {
    accountId: payer.toString(),
    async createPartiallySignedTransferTransaction(requirements: X402Requirements): Promise<string> {
      if (requirements.network !== X402_TESTNET) throw new Error(`network ${requirements.network} is not Hedera testnet`);
      const feePayer = requirements.extra?.["feePayer"];
      if (typeof feePayer !== "string") throw new Error("feePayer is required in paymentRequirements.extra");
      if (!/^[1-9]\d{0,15}$/.test(String(requirements.amount))) throw new Error("amount must be a positive integer of base units");
      const amount = Number(requirements.amount);
      if (!/^\d+\.\d+\.\d+$/.test(String(requirements.asset)) || String(requirements.asset) === "0.0.0") throw new Error("only a Hedera token can be paid here");
      const token = TokenId.fromString(String(requirements.asset));
      const payTo = AccountId.fromString(String(requirements.payTo));
      const tx = new TransferTransaction()
        .addTokenTransfer(token, payer, -amount)
        .addTokenTransfer(token, payTo, amount)
        .setTransactionId(TransactionId.generate(AccountId.fromString(feePayer)));
      if (options.nodeAccountIds !== undefined) {
        tx.setNodeAccountIds(options.nodeAccountIds.map((id) => AccountId.fromString(id))).freeze();
      } else {
        const client = Client.forTestnet();
        try {
          tx.freezeWith(client);
        } finally {
          client.close();
        }
      }
      await tx.signWith(publicKey, (message) => agent.signHederaBytes(message));
      return Buffer.from(tx.toBytes()).toString("base64");
    },
  };
}
