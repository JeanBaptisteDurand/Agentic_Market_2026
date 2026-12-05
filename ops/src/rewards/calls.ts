/**
 * Paid calls of a skill in an epoch's window (pure): the `revenue` lines its machines wrote on
 * their ledger topics in the window, each counted only when its settlement transaction is on the
 * mirror node, succeeded, and moved at least the line's amount of Circle USDC from the line's payer
 * to the machine (as the indexer's settlement audit, services/api/src/settlementAudit.ts). Lines
 * naming one transaction (a credit pack and its calls) count while their sum stays within what that
 * transaction credited the machine and debited the payer. The creator's own payments never count.
 */
import { LedgerLineMessageSchema, compareConsensusTimestamps, decodeHcsMessage, isEntityId, isTransactionId, toDashTransactionId } from "@am/sdk";
import type { TopicMessage } from "./message.ts";

export type RevenueLine = {
  machineAccount: string;
  consensusTimestamp: string;
  sequenceNumber: number;
  txId: string;
  payer: string;
  amount: bigint;
  /** The EIP-712 hash of the receipt behind the line, lowercase; null when the line names none. */
  receiptHash: string | null;
};

/** What the mirror node shows of one transaction (null: not found). */
export type Settlement = { success: boolean; credited: ReadonlyMap<string, bigint>; debited: ReadonlyMap<string, bigint> };

/** True when `ts` is in [from, to): an epoch ends where the next begins, a line counts in one epoch only. */
export function inWindow(ts: string, window: { from: string; to: string }): boolean {
  return compareConsensusTimestamps(ts, window.from) >= 0 && compareConsensusTimestamps(ts, window.to) < 0;
}

/** The `revenue` lines of one machine's ledger topic in the window (only the messages the machine itself paid for). */
export function revenueLines(messages: readonly TopicMessage[], machineAccount: string, window: { from: string; to: string }): RevenueLine[] {
  const out: RevenueLine[] = [];
  for (const m of messages) {
    if (m.payerAccountId !== machineAccount || !inWindow(m.consensusTimestamp, window)) continue;
    const d = decodeHcsMessage(LedgerLineMessageSchema, m.bytes);
    if (!d.ok) continue;
    const line = d.message.line;
    if (line.kind !== "revenue" || line.asset !== "USDC") continue;
    if (typeof line.txId !== "string" || !isTransactionId(line.txId) || !isEntityId(line.counterparty)) continue;
    const amount = BigInt(line.amount);
    if (amount <= 0n) continue;
    out.push({ machineAccount, consensusTimestamp: m.consensusTimestamp, sequenceNumber: m.sequenceNumber, txId: toDashTransactionId(line.txId), payer: line.counterparty, amount, receiptHash: line.receiptHash ? line.receiptHash.toLowerCase() : null });
  }
  return out;
}

export type PaidCallCount = { paidCalls: number; unsettled: number; selfPaid: number };

/**
 * The settled lines among `lines` (any machines), in consensus order: a line is settled when its
 * transaction succeeded and, with the settled lines before it naming that transaction, stays within
 * what it credited the line's machine and debited the line's payer.
 */
export function settledLines(lines: readonly RevenueLine[], settlements: ReadonlyMap<string, Settlement | null>): { settled: RevenueLine[]; unsettled: number } {
  const sorted = [...lines].sort((a, b) => compareConsensusTimestamps(a.consensusTimestamp, b.consensusTimestamp) || a.sequenceNumber - b.sequenceNumber);
  const creditUsed = new Map<string, bigint>();
  const debitUsed = new Map<string, bigint>();
  const settled: RevenueLine[] = [];
  let unsettled = 0;
  for (const l of sorted) {
    const s = settlements.get(l.txId) ?? null;
    const creditKey = `${l.txId}|${l.machineAccount}`;
    const debitKey = `${l.txId}|${l.payer}`;
    const credit = (creditUsed.get(creditKey) ?? 0n) + l.amount;
    const debit = (debitUsed.get(debitKey) ?? 0n) + l.amount;
    if (s === null || !s.success || credit > (s.credited.get(l.machineAccount) ?? 0n) || debit > (s.debited.get(l.payer) ?? 0n)) {
      unsettled++;
      continue;
    }
    creditUsed.set(creditKey, credit);
    debitUsed.set(debitKey, debit);
    settled.push(l);
  }
  return { settled, unsettled };
}

/** Counts the settled paid calls among `lines` (any machines of one skill), in consensus order; the creator's own are `selfPaid`. */
export function countPaidCalls(lines: readonly RevenueLine[], settlements: ReadonlyMap<string, Settlement | null>, creatorAccount: string | null): PaidCallCount {
  const { settled, unsettled } = settledLines(lines, settlements);
  const selfPaid = creatorAccount === null ? 0 : settled.filter((l) => l.payer === creatorAccount).length;
  return { paidCalls: settled.length - selfPaid, unsettled, selfPaid };
}
