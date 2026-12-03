/**
 * Who paid: the facilitator names the payer by its Hedera account (`0.0.x`); a receipt names it by
 * its EVM address (lowercase), because `ReceiptVotes` checks `payer == msg.sender`; a ledger line
 * names it by its account (the indexer classes revenues by account). The mirror node links both.
 */
import { createMirrorNodeClient, fromLongZeroAddress, isEntityId, type MirrorNodeClient } from "@am/sdk";

export type PayerIdentity = {
  /** The payer's Hedera account, `0.0.x`. */
  accountId: string;
  /** Its EVM address (its ECDSA alias, else its long-zero address), lowercase. */
  evmAddress: `0x${string}`;
};

export interface PayerDirectory {
  /** The EVM address of an account (alias first); null if the account is unknown. */
  evmAddressOf(accountId: string): Promise<string | null>;
  /** The account of an EVM address; null if none. */
  accountIdOf(evmAddress: string): Promise<string | null>;
}

/** The mirror node as the directory. */
export function createPayerDirectory(options: { mirror?: MirrorNodeClient } = {}): PayerDirectory {
  const mirror = options.mirror ?? createMirrorNodeClient();
  return {
    evmAddressOf: (accountId) => mirror.getEvmAddress(accountId),
    async accountIdOf(evmAddress) {
      return (await mirror.getAccount(evmAddress))?.account ?? null;
    },
  };
}

/**
 * Both names of a payer from what the facilitator gave (`0.0.x` or `0x…`). The mirror node gives an
 * account's EVM address (its ECDSA alias, or its long-zero address when it has none). A failed or
 * empty lookup gives null, never a guess: a receipt naming the long-zero address of an account
 * that has an alias could not be voted on (`ReceiptVotes` checks `payer == msg.sender`), and its
 * credit proofs would never match. The caller answers 402 before any settlement; only real
 * answers are cached.
 */
export async function resolvePayer(raw: string, directory: PayerDirectory): Promise<PayerIdentity | null> {
  let resolved = caches.get(directory);
  if (!resolved) {
    resolved = new Map();
    caches.set(directory, resolved);
  }
  const cached = resolved.get(raw);
  if (cached) return cached;
  let identity: PayerIdentity | null = null;
  const isAccountId: boolean = isEntityId(String(raw));
  if (isAccountId) {
    let evm: string | null = null;
    try {
      evm = await directory.evmAddressOf(raw);
    } catch {
      evm = null;
    }
    identity = evm !== null && /^0x[0-9a-fA-F]{40}$/.test(evm) ? { accountId: raw, evmAddress: evm.toLowerCase() as `0x${string}` } : null;
  } else if (/^0x[0-9a-fA-F]{40}$/.test(raw)) {
    const longZero = fromLongZeroAddress(raw);
    let accountId = longZero;
    if (accountId === null) {
      try {
        accountId = await directory.accountIdOf(raw);
      } catch {
        accountId = null;
      }
    }
    identity = accountId === null ? null : { accountId, evmAddress: raw.toLowerCase() as `0x${string}` };
  }
  if (identity) {
    if (resolved.size > 10_000) resolved.clear();
    resolved.set(raw, identity);
  }
  return identity;
}

/** One cache per directory: an account's names do not change. */
const caches = new WeakMap<PayerDirectory, Map<string, PayerIdentity>>();
