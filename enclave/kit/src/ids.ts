/**
 * A Hedera transaction id from a facilitator or the hiero SDK (`0.0.x@seconds.nanos`, maybe with
 * `?scheduled` or `/nonce`, nanos maybe unpadded) in the dash form that receipts, ledger lines and
 * HashScan links use (`0.0.x-seconds-nanos`, 9 digits); null if it is not one.
 */
export function normalizeTransactionId(transaction: string): string | null {
  const m = /^(\d+\.\d+\.\d+)[@-](\d{1,12})[.-](\d{1,9})(?:[/?].*)?$/.exec(transaction.trim());
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]!.padStart(9, "0")}`;
}

/** Like `normalizeTransactionId`, but throws when the text is not a transaction id. */
export function dashTransactionId(transaction: string): string {
  const id = normalizeTransactionId(transaction);
  if (id === null) throw new Error("not a Hedera transaction id");
  return id;
}
