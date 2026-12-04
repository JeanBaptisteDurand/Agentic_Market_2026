/**
 * Incremental reads of the Hedera mirror node (through the `@am/sdk` client): contract logs
 * and HCS topics read from where the last read stopped, account and contract lookups cached,
 * the topics an account created, and an account's USDC transfers.
 *
 * Only validated ids and timestamps are put in a path. A 404 is "not there (yet)"; a network
 * error, a timeout, a 429 or a 5xx is transient (`isTransient`): the refresh stops and keeps
 * the last good data.
 */
import { z } from "zod";
import type { Abi } from "viem";
import {
  MirrorNodeError,
  isConsensusTimestamp,
  isEntityId,
  type AssembledTopicMessage,
  type MirrorNodeClient,
} from "@am/sdk";
import { byChainOrder, compareTimestamps, decodeLog, type ChainEvent } from "./events.ts";

export type Mirror = MirrorNodeClient;

/** True for an error that says "try again later" rather than "this entity is wrong". */
export function isTransient(error: unknown): boolean {
  if (!(error instanceof MirrorNodeError)) return false;
  return error.status === null || error.status === 429 || error.status >= 500;
}

/** The consensus timestamp one nanosecond before `ts`. */
export function justBefore(ts: string): string {
  const [s = "0", n = "0"] = ts.split(".");
  const nanos = Number(n.padEnd(9, "0"));
  if (nanos > 0) return `${s}.${String(nanos - 1).padStart(9, "0")}`;
  return `${BigInt(s) - 1n}.999999999`;
}

/** Unix seconds of a consensus timestamp. */
export function tsSeconds(ts: string): number {
  return Number(ts.split(".")[0] ?? "0");
}

/** ISO 8601 (milliseconds) of a consensus timestamp. */
export function tsIso(ts: string): string {
  const [s = "0", n = "0"] = ts.split(".");
  return new Date(Number(s) * 1000 + Math.floor(Number(n.padEnd(9, "0")) / 1_000_000)).toISOString();
}

// ---------------------------------------------------------------- contract logs

/** All the decoded events of one contract, read incrementally and kept in chain order. */
export class LogStream {
  readonly contract: string;
  readonly abi: Abi;
  events: ChainEvent[] = [];
  /** Logs that no event of the ABI matches (skipped). */
  undecodable = 0;
  private readonly seen = new Set<string>();
  private cursor: string | undefined;

  constructor(contract: string, abi: Abi) {
    this.contract = contract;
    this.abi = abi;
  }

  /** Reads the new logs; returns how many events were added. */
  async poll(mirror: Mirror, maxPages = 10): Promise<number> {
    const logs = await mirror.getContractLogs(this.contract, { afterTimestamp: this.cursor, order: "asc", limit: 100, maxPages });
    let added = 0;
    let newest: string | null = null;
    for (const log of logs) {
      if (!isConsensusTimestamp(log.consensusTimestamp)) continue;
      const key = `${log.consensusTimestamp}#${log.index}`;
      if (newest === null || compareTimestamps(log.consensusTimestamp, newest) > 0) newest = log.consensusTimestamp;
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      const event = decodeLog(this.abi, log);
      if (event) {
        this.events.push(event);
        added++;
      } else {
        this.undecodable++;
      }
    }
    // Resume just before the newest timestamp read: the logs of one transaction may straddle two pages.
    if (newest !== null) this.cursor = justBefore(newest);
    if (added > 0) this.events.sort(byChainOrder);
    return added;
  }

  named(name: string): ChainEvent[] {
    return this.events.filter((e) => e.name === name);
  }
}

// ---------------------------------------------------------------- HCS topics

export type TopicMessage = AssembledTopicMessage & {
  /** The message parsed as JSON; undefined when it is not UTF-8 JSON. */
  json: unknown;
};

function parseMessageJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
}

/** All the whole messages of one topic, read incrementally, in sequence order. */
export class TopicStream {
  readonly topicId: string;
  messages: TopicMessage[] = [];
  private readonly seen = new Set<number>();
  private resumeAfter: string | undefined;

  constructor(topicId: string) {
    if (!isEntityId(topicId)) throw new Error(`not a topic id: ${topicId}`);
    this.topicId = topicId;
  }

  async poll(mirror: Mirror, maxPages = 10): Promise<number> {
    const result = await mirror.readTopic(this.topicId, { afterTimestamp: this.resumeAfter, maxPages });
    let added = 0;
    for (const m of result.messages) {
      if (this.seen.has(m.sequenceNumber)) continue;
      this.seen.add(m.sequenceNumber);
      this.messages.push({ ...m, json: parseMessageJson(m.bytes) });
      added++;
    }
    if (result.resumeAfter) this.resumeAfter = result.resumeAfter;
    if (added > 0) this.messages.sort((a, b) => a.sequenceNumber - b.sequenceNumber);
    return added;
  }
}

// ---------------------------------------------------------------- accounts, contracts, tokens

const IntSchema = z.union([z.number().int(), z.bigint()]).transform((v) => BigInt(v));

const AccountSchema = z.object({
  account: z.string().refine(isEntityId),
  evm_address: z.string().nullable().optional(),
  created_timestamp: z.string().nullable().optional(),
  deleted: z.boolean().optional(),
  balance: z.object({ balance: IntSchema }).nullable().optional(),
});

export type AccountInfo = {
  account: string;
  evmAddress: `0x${string}` | null;
  createdTimestamp: string | null;
  balanceTinybars: bigint;
};

/** An account by `0.0.x` or EVM address; null if the mirror node does not know it (yet). */
export async function fetchAccount(mirror: Mirror, idOrAddress: string): Promise<AccountInfo | null> {
  if (!isEntityId(idOrAddress) && !/^0x[0-9a-fA-F]{40}$/.test(idOrAddress)) throw new Error("bad account reference");
  const json = await mirror.getJson(`/api/v1/accounts/${idOrAddress}?transactions=false`);
  if (json === null) return null;
  const parsed = AccountSchema.safeParse(json);
  if (!parsed.success) throw new MirrorNodeError("unexpected account from the mirror node", 200);
  const a = parsed.data;
  const evm = a.evm_address && /^0x[0-9a-fA-F]{40}$/.test(a.evm_address) ? (a.evm_address.toLowerCase() as `0x${string}`) : null;
  const created = a.created_timestamp && isConsensusTimestamp(a.created_timestamp) ? a.created_timestamp : null;
  return { account: a.account, evmAddress: evm, createdTimestamp: created, balanceTinybars: a.balance?.balance ?? 0n };
}

const ContractSchema = z.object({ contract_id: z.string().refine(isEntityId) });

/** The `0.0.x` id of a contract by its EVM address; null if unknown. */
export async function fetchContractId(mirror: Mirror, address: string): Promise<string | null> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error("bad contract address");
  const json = await mirror.getJson(`/api/v1/contracts/${address}`);
  if (json === null) return null;
  const parsed = ContractSchema.safeParse(json);
  return parsed.success ? parsed.data.contract_id : null;
}

const TokenSchema = z.object({ token_id: z.string(), decimals: z.union([z.string().regex(/^\d+$/), z.number().int()]), symbol: z.string().optional() });

/** A token's decimals and symbol; null if unknown. */
export async function fetchToken(mirror: Mirror, tokenId: string): Promise<{ decimals: number; symbol: string | null } | null> {
  if (!isEntityId(tokenId)) throw new Error("bad token id");
  const json = await mirror.getJson(`/api/v1/tokens/${tokenId}`);
  if (json === null) return null;
  const parsed = TokenSchema.safeParse(json);
  if (!parsed.success) return null;
  const decimals = Number(parsed.data.decimals);
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) return null;
  return { decimals, symbol: parsed.data.symbol?.slice(0, 24) ?? null };
}

// ---------------------------------------------------------------- transactions of an account

const TransactionsSchema = z.object({
  transactions: z.array(
    z.object({
      consensus_timestamp: z.string(),
      transaction_id: z.string(),
      name: z.string(),
      result: z.string(),
      entity_id: z.string().nullable().optional(),
      token_transfers: z
        .array(z.object({ token_id: z.string(), account: z.string(), amount: IntSchema }))
        .nullable()
        .optional(),
    }),
  ),
  links: z.object({ next: z.string().nullable().optional() }).optional(),
});
type Transactions = z.output<typeof TransactionsSchema>;

async function transactionsPage(mirror: Mirror, path: string): Promise<Transactions | null> {
  const json = await mirror.getJson(path);
  if (json === null) return null;
  const parsed = TransactionsSchema.safeParse(json);
  if (!parsed.success) throw new MirrorNodeError("unexpected transactions from the mirror node", 200);
  return parsed.data;
}

export type CreatedTopic = { topicId: string; consensusTimestamp: string; transactionId: string };

/**
 * The topics an account created and paid for itself, oldest first, from `from` (a consensus
 * timestamp, inclusive; the account's creation when it is known).
 */
export async function createdTopics(mirror: Mirror, account: string, from: string | null, options: { limit?: number; maxPages?: number } = {}): Promise<CreatedTopic[]> {
  if (!isEntityId(account)) throw new Error("bad account id");
  if (from !== null && !isConsensusTimestamp(from)) throw new Error("bad timestamp");
  const limit = options.limit ?? 10;
  let path: string | null =
    `/api/v1/transactions?account.id=${account}&transactiontype=CONSENSUSCREATETOPIC&result=success&order=asc&limit=${limit}` +
    (from ? `&timestamp=gte:${from}` : "");
  const topics: CreatedTopic[] = [];
  let pages = 0;
  while (path !== null && pages < (options.maxPages ?? 3) && topics.length < limit) {
    const page: Transactions | null = await transactionsPage(mirror, path);
    if (page === null) break;
    for (const t of page.transactions) {
      // Paid by the account itself: its transaction id starts with it.
      if (t.name !== "CONSENSUSCREATETOPIC" || t.result !== "SUCCESS") continue;
      if (!t.transaction_id.startsWith(`${account}-`) || !t.entity_id || !isEntityId(t.entity_id)) continue;
      if (!isConsensusTimestamp(t.consensus_timestamp)) continue;
      topics.push({ topicId: t.entity_id, consensusTimestamp: t.consensus_timestamp, transactionId: t.transaction_id });
    }
    path = page.links?.next ?? null;
    pages++;
  }
  return topics.slice(0, limit);
}

export type TokenTransfer = {
  consensusTimestamp: string;
  transactionId: string;
  /** The account that received the tokens. */
  to: string;
  amount: bigint;
};

/**
 * The transfers of one token sent by an account (its successful transactions where its balance
 * of the token went down, and another account's went up), read incrementally. With `until`, only
 * the transactions before that consensus timestamp are read, and the stream is `done` once it has
 * read them all (a gap read again under a stream that keeps its transfers: red team 2 review).
 */
export class OutgoingTransfers {
  readonly account: string;
  readonly tokenId: string;
  readonly until: string | null;
  transfers: TokenTransfer[] = [];
  private readonly seen = new Set<string>();
  private nextPath: string | null = null;
  private started = false;
  private finished = false;

  constructor(account: string, tokenId: string, until: string | null = null) {
    if (!isEntityId(account) || !isEntityId(tokenId)) throw new Error("bad id");
    if (until !== null && !isConsensusTimestamp(until)) throw new Error("bad timestamp");
    this.account = account;
    this.tokenId = tokenId;
    this.until = until;
  }

  /** A bounded stream (`until`) that has read every transaction before its bound. */
  get done(): boolean {
    return this.finished;
  }

  async poll(mirror: Mirror, from: string | null, maxPages = 10): Promise<number> {
    if (!this.started) {
      this.nextPath =
        `/api/v1/transactions?account.id=${this.account}&order=asc&limit=100` +
        (from && isConsensusTimestamp(from) ? `&timestamp=gte:${from}` : "") +
        (this.until !== null ? `&timestamp=lt:${this.until}` : "");
      this.started = true;
    }
    let added = 0;
    let pages = 0;
    let newest: string | null = null;
    while (this.nextPath !== null && pages < maxPages) {
      const path: string = this.nextPath;
      const page: Transactions | null = await transactionsPage(mirror, path);
      pages++;
      if (page === null) break;
      let pastBound = false;
      for (const t of page.transactions) {
        // a bounded stream stops at its bound, whatever the next link keeps of the filter
        if (this.until !== null && isConsensusTimestamp(t.consensus_timestamp) && compareTimestamps(t.consensus_timestamp, this.until) >= 0) {
          pastBound = true;
          break;
        }
        if (isConsensusTimestamp(t.consensus_timestamp) && (newest === null || compareTimestamps(t.consensus_timestamp, newest) > 0)) {
          newest = t.consensus_timestamp;
        }
        // one record per consensus timestamp: a contract's child records and a scheduled
        // transaction share their parent's transaction id (red team 2, T4)
        if (t.result !== "SUCCESS" || !t.token_transfers || this.seen.has(t.consensus_timestamp)) continue;
        const moves = t.token_transfers.filter((m) => m.token_id === this.tokenId);
        const sent = moves.some((m) => m.account === this.account && m.amount < 0n);
        if (!sent) continue;
        this.seen.add(t.consensus_timestamp);
        for (const m of moves) {
          if (m.account !== this.account && m.amount > 0n && isEntityId(m.account)) {
            this.transfers.push({ consensusTimestamp: t.consensus_timestamp, transactionId: t.transaction_id, to: m.account, amount: m.amount });
            added++;
          }
        }
      }
      const next = page.links?.next ?? null;
      if ((next === null || pastBound) && this.until !== null) {
        // Every transaction before the bound is read: nothing more to read.
        this.nextPath = null;
        this.finished = true;
        break;
      }
      if (next === null) {
        // Caught up: next time, start after the newest transaction seen.
        this.nextPath = newest
          ? `/api/v1/transactions?account.id=${this.account}&order=asc&limit=100&timestamp=gt:${newest}`
          : path;
        break;
      }
      this.nextPath = next;
    }
    return added;
  }
}
