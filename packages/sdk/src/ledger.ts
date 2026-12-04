/**
 * Building `ledger-<agent>` lines. A receipt becomes one line (I9): only its hash goes on
 * HCS, never the receipt itself. Encoding the line into an HCS message (1 KB at most) is
 * `encodeHcsMessage` (src/hcs.ts).
 */
import { isDashTransactionId } from "./ids.ts";
import { LedgerLineSchema, type LedgerLine, type ServiceChangeEvent } from "./contracts/ledgerLine.ts";
import { SignedReceiptSchema, type SignedReceipt } from "./contracts/receipt.ts";
import { receiptHash } from "./receipts.ts";

export class LedgerError extends Error {
  override name = "LedgerError";
}

/**
 * The ledger line of a receipt.
 * - `revenue`: written by the machine that signed the receipt (the payer is the counterparty);
 * - `usdc-cost`: written by a machine that bought something and kept the seller's receipt
 *   (the seller is the counterparty).
 *
 * `txId` is the receipt's `payment` when that is a transaction id. For a call served
 * from a credit pack (`credit:<id>`), pass the transaction that bought the pack.
 */
export function ledgerLineFromReceipt(
  signed: SignedReceipt,
  options: { kind: "revenue" | "usdc-cost"; counterparty: string; txId?: string },
): LedgerLine {
  const { receipt } = SignedReceiptSchema.parse(signed);
  let txId: string;
  if (isDashTransactionId(receipt.payment)) {
    if (options.txId !== undefined && options.txId !== receipt.payment) {
      throw new LedgerError("txId differs from the receipt's payment");
    }
    txId = receipt.payment;
  } else {
    if (options.txId === undefined) {
      throw new LedgerError("a credit-pack receipt needs the transaction that bought the pack (txId)");
    }
    txId = options.txId;
  }
  return LedgerLineSchema.parse({
    kind: options.kind,
    amount: receipt.amount,
    asset: "USDC",
    counterparty: options.counterparty,
    txId,
    receiptHash: receiptHash(receipt),
    at: receipt.timestamp,
  });
}

/** A declared off-chain cost (the VM at Phala, the model at RedPill), in micro-dollars. */
export function offchainCostLine(input: { amountMicroUsd: bigint; vendor: string; at: number; period?: { from: number; to: number } }): LedgerLine {
  return LedgerLineSchema.parse({
    kind: "offchain-cost",
    amount: input.amountMicroUsd.toString(),
    asset: "USD",
    counterparty: null,
    vendor: input.vendor,
    txId: "offchain",
    receiptHash: null,
    at: input.at,
    period: input.period,
  });
}

/** HBAR fees: of one transaction, or an aggregate over a period (`txId` null). */
export function hbarFeeLine(input: { tinybars: bigint; at: number; txId?: string; period?: { from: number; to: number } }): LedgerLine {
  return LedgerLineSchema.parse({
    kind: "hbar-fee",
    amount: input.tinybars.toString(),
    asset: "HBAR",
    counterparty: null,
    txId: input.txId ?? null,
    receiptHash: null,
    at: input.at,
    period: input.period,
  });
}

/**
 * A paid service changed (a new price, a stop, a resume): no money moves. `amount` is the price
 * after the change (for a stop or a resume, the price it keeps), `previousAmount` the price before,
 * both in Circle USDC base units; `reason` a short code (`balance-under-floor`).
 */
export function serviceChangeLine(input: { event: ServiceChangeEvent; service: string; amount: bigint; previousAmount: bigint; reason: string; at: number }): LedgerLine {
  return LedgerLineSchema.parse({
    kind: "service-change",
    amount: input.amount.toString(),
    asset: "USDC",
    counterparty: null,
    txId: null,
    receiptHash: null,
    at: input.at,
    event: input.event,
    service: input.service,
    previousAmount: input.previousAmount.toString(),
    reason: input.reason,
  });
}
