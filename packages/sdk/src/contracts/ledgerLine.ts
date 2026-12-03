/**
 * One line of the `ledger-<agent>` HCS topic of a sealed agent: a revenue or a cost
 * (ARCHITECTURE § 5.5, spec S2 § 1, spec S5 § 5). Only the receipt's hash goes on HCS
 * (I9); there is no `receipts` topic.
 *
 * Authorship: the topic's submit key is the agent key born in the enclave, so only the
 * agent can write a line; the line itself carries no second signature.
 */
import { z } from "zod";
import { isDashTransactionId } from "../ids.ts";
import { BaseUnitsSchema, Bytes32Schema, EntityIdSchema, TransactionIdSchema, UnixSecondsSchema } from "./primitives.ts";

/**
 * - `revenue`: a payment received (the payer is the counterparty);
 * - `usdc-cost`: USDC paid on Hedera (an x402 purchase, a share of the split);
 * - `hbar-fee`: HBAR network fees;
 * - `offchain-cost`: a cost paid outside Hedera (the VM, the model), declared and marked as such.
 */
export const LEDGER_LINE_KINDS = ["revenue", "usdc-cost", "hbar-fee", "offchain-cost"] as const;
export const LedgerLineKindSchema = z.enum(LEDGER_LINE_KINDS);
export type LedgerLineKind = z.infer<typeof LedgerLineKindSchema>;

/**
 * Units of `amount`:
 * - `USDC`: Circle USDC `0.0.429274`, 6 decimals;
 * - `HBAR`: tinybars (8 decimals);
 * - `USD`: a declared off-chain cost in micro-dollars (6 decimals).
 */
export const LEDGER_ASSETS = ["USDC", "HBAR", "USD"] as const;
export const LedgerAssetSchema = z.enum(LEDGER_ASSETS);
export type LedgerAsset = z.infer<typeof LedgerAssetSchema>;

export const LedgerLineSchema = z
  .strictObject({
    kind: LedgerLineKindSchema,
    amount: BaseUnitsSchema,
    asset: LedgerAssetSchema,
    /** The other account: the payer of a revenue, the payee of a USDC cost; null for fees and off-chain costs. */
    counterparty: EntityIdSchema.nullable(),
    /** For an off-chain cost: who was paid (`phala`, `redpill`). */
    vendor: z
      .string()
      .regex(/^[a-z][a-z0-9-]{0,31}$/, "expected a short lowercase vendor name")
      .optional(),
    /**
     * The Hedera transaction (dash form); `"offchain"` for an off-chain cost; null for an
     * aggregate of network fees over `period`. For a call served from a credit pack, the
     * transaction that bought the pack.
     */
    txId: z.union([TransactionIdSchema, z.literal("offchain")]).nullable(),
    /** The EIP-712 hash of the receipt behind the line, if any (docs/contracts/receipts.md). */
    receiptHash: Bytes32Schema.nullable(),
    /** When the revenue or cost happened, unix seconds (the receipt's timestamp for a receipt line). */
    at: UnixSecondsSchema,
    /** For an aggregate or a daily off-chain cost: the time span covered, unix seconds. */
    period: z.strictObject({ from: UnixSecondsSchema, to: UnixSecondsSchema }).optional(),
  })
  .superRefine((line, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: "custom", message });
    const onChainTx = isDashTransactionId(line.txId);
    switch (line.kind) {
      case "revenue":
      case "usdc-cost":
        if (line.asset !== "USDC") fail(`a ${line.kind} line is in USDC`);
        if (!onChainTx) fail(`a ${line.kind} line names its Hedera transaction`);
        if (line.counterparty === null) fail(`a ${line.kind} line names its counterparty account`);
        break;
      case "hbar-fee":
        if (line.asset !== "HBAR") fail("an hbar-fee line is in HBAR");
        if (line.txId === "offchain") fail("an hbar-fee line is on chain");
        if (line.txId === null && !line.period) fail("an aggregate hbar-fee line (txId null) needs a period");
        break;
      case "offchain-cost":
        if (line.asset !== "USD") fail("an offchain-cost line is declared in USD");
        if (line.txId !== "offchain") fail('an offchain-cost line has txId "offchain"');
        if (!line.vendor) fail("an offchain-cost line names its vendor");
        break;
    }
    if (line.period && line.period.from > line.period.to) fail("period.from is after period.to");
  });
export type LedgerLine = z.infer<typeof LedgerLineSchema>;
