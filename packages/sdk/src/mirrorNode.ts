/**
 * A read-only client for the Hedera mirror node REST API (testnet by default).
 *
 * - `fetch` is injectable, so tests run offline.
 * - Integers are read exactly: an integer above 2^53 (a balance in tinybars, an allowance)
 *   becomes a bigint, read from the source text of the JSON; amounts are always bigint.
 * - Pages are followed through `links.next`, up to `maxPages` (default 5).
 * - A 404 on a single entity (an account, a contract result) returns null.
 */
import { z } from "zod";
import { HEDERA_TESTNET } from "./constants.ts";
import { assembleChunks, type AssembleResult, type RawTopicMessage } from "./hcs.ts";
import { isConsensusTimestamp, isEntityId, isTransactionId, toDashTransactionId } from "./ids.ts";
import type { FetchLike } from "./jsonRpc.ts";

export class MirrorNodeError extends Error {
  override name = "MirrorNodeError";
  readonly status: number | null;
  constructor(message: string, status: number | null) {
    super(message);
    this.status = status;
  }
}

/**
 * `JSON.parse` that keeps integers above 2^53 exact (as bigint), using the source text the
 * reviver receives (JSON.parse source text access, Node 21+ and current browsers).
 */
export function parseJsonExact(text: string): unknown {
  return JSON.parse(text, (_key: string, value: unknown, context?: { source?: string }) => {
    if (typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value)) {
      const source = context?.source;
      if (source !== undefined && /^-?\d+$/.test(source)) return BigInt(source);
      throw new MirrorNodeError("an integer above 2^53 cannot be read exactly by this runtime", null);
    }
    return value;
  });
}

/** An integer of the mirror node (JSON number, or bigint when above 2^53), always as bigint. */
const IntSchema = z.union([z.number().int(), z.bigint()]).transform((v) => BigInt(v));
const IdSchema = z.string().refine(isEntityId, "expected 0.0.x");
const LinksSchema = z.object({ next: z.string().nullable().optional() }).optional();

const AccountResponseSchema = z.object({
  account: IdSchema,
  evm_address: z.string().nullable().optional(),
  deleted: z.boolean().optional(),
  balance: z
    .object({
      balance: IntSchema,
      timestamp: z.string().nullable().optional(),
      tokens: z.array(z.object({ token_id: IdSchema, balance: IntSchema })).optional(),
    })
    .nullable()
    .optional(),
});

export type MirrorAccount = {
  account: string;
  /** The EVM address (an ECDSA alias, or the long-zero address); lowercase; null if none. */
  evmAddress: `0x${string}` | null;
  deleted: boolean;
  balanceTinybars: bigint;
  /** Token balances of the last balance snapshot (a few minutes old at most). */
  tokens: Array<{ tokenId: string; balance: bigint }>;
};

const TokenRelationshipsSchema = z.object({
  tokens: z.array(z.object({ token_id: IdSchema, balance: IntSchema, decimals: z.number().int().optional() })),
  links: LinksSchema,
});

const AllowancesSchema = z.object({
  allowances: z.array(
    z.object({
      owner: IdSchema,
      spender: IdSchema,
      token_id: IdSchema,
      amount: IntSchema,
      amount_granted: IntSchema,
      timestamp: z.object({ from: z.string(), to: z.string().nullable().optional() }).optional(),
    }),
  ),
  links: LinksSchema,
});

export type TokenAllowance = {
  owner: string;
  spender: string;
  tokenId: string;
  /** What remains of the allowance. */
  amount: bigint;
  /** What was granted. */
  amountGranted: bigint;
};

const TopicMessagesSchema = z.object({
  messages: z.array(
    z.object({
      consensus_timestamp: z.string(),
      sequence_number: z.number().int(),
      message: z.string(),
      payer_account_id: z.string(),
      chunk_info: z
        .object({
          number: z.number().int(),
          total: z.number().int(),
          initial_transaction_id: z.object({
            account_id: z.string(),
            transaction_valid_start: z.string(),
            nonce: z.number().int().optional(),
            scheduled: z.boolean().optional(),
          }),
        })
        .nullable()
        .optional(),
    }),
  ),
  links: LinksSchema,
});

const ContractResultSchema = z.object({
  contract_id: z.string().nullable().optional(),
  from: z.string().nullable().optional(),
  to: z.string().nullable().optional(),
  function_parameters: z.string().nullable().optional(),
  gas_used: IntSchema.nullable().optional(),
  hash: z.string(),
  /** Only in the detail endpoint (`/contracts/results/{id}`), not in lists (verified on testnet, 3/12). */
  result: z.string().nullable().optional(),
  status: z.string().nullable().optional(),
  timestamp: z.string(),
  error_message: z.string().nullable().optional(),
});

export type ContractResult = {
  contractId: string | null;
  from: string | null;
  to: string | null;
  functionParameters: string | null;
  gasUsed: bigint | null;
  /** The EVM transaction hash. */
  hash: string;
  /** `SUCCESS`, `CONTRACT_REVERT_EXECUTED`…; null in lists (the mirror node gives it in the detail only). */
  result: string | null;
  /** `0x1` success, `0x0` failure; null in lists. */
  status: string | null;
  consensusTimestamp: string;
  /** Revert data or message, if any. */
  errorMessage: string | null;
};

const LogSchema = z.object({
  address: z.string(),
  contract_id: z.string().nullable().optional(),
  data: z.string().nullable().optional(),
  index: z.number().int(),
  topics: z.array(z.string()),
  /** Absent from the logs inside a contract result detail (verified on testnet, 3/12). */
  timestamp: z.string().optional(),
  transaction_hash: z.string().nullable().optional(),
});

export type ContractLog = {
  address: string;
  contractId: string | null;
  data: string;
  index: number;
  topics: string[];
  consensusTimestamp: string;
  transactionHash: string | null;
};

const toContractResult = (r: z.output<typeof ContractResultSchema>): ContractResult => ({
  contractId: r.contract_id ?? null,
  from: r.from ?? null,
  to: r.to ?? null,
  functionParameters: r.function_parameters ?? null,
  gasUsed: r.gas_used ?? null,
  hash: r.hash,
  result: r.result ?? null,
  status: r.status ?? null,
  consensusTimestamp: r.timestamp,
  errorMessage: r.error_message ?? null,
});

const toLog = (l: z.output<typeof LogSchema>, parent?: { timestamp: string; hash: string }): ContractLog => ({
  address: l.address,
  contractId: l.contract_id ?? null,
  data: l.data ?? "0x",
  index: l.index,
  topics: l.topics,
  consensusTimestamp: l.timestamp ?? parent?.timestamp ?? "",
  transactionHash: l.transaction_hash ?? parent?.hash ?? null,
});

export type MirrorNodeOptions = {
  /** Default: the public testnet mirror node. */
  baseUrl?: string;
  fetch?: FetchLike;
  /** Per request; default 10 s. */
  timeoutMs?: number;
};

export type PageOptions = { limit?: number; order?: "asc" | "desc"; maxPages?: number };

function checkId(value: string, what: string): void {
  if (!isEntityId(value)) throw new MirrorNodeError(`${what} must be a 0.0.x id: ${JSON.stringify(value)}`, null);
}

function checkIdOrAddress(value: string, what: string): void {
  if (!isEntityId(value) && !/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new MirrorNodeError(`${what} must be a 0.0.x id or an EVM address: ${JSON.stringify(value)}`, null);
  }
}

function checkTimestamp(value: string | undefined): void {
  if (value !== undefined && !isConsensusTimestamp(value)) throw new MirrorNodeError(`bad consensus timestamp: ${value}`, null);
}

export function createMirrorNodeClient(options: MirrorNodeOptions = {}) {
  const baseUrl = (options.baseUrl ?? HEDERA_TESTNET.mirrorNodeUrl).replace(/\/+$/, "");
  const fetchFn: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const timeoutMs = options.timeoutMs ?? 10_000;

  /** GET a path (`/api/v1/...`) or a `links.next` path; null on 404. */
  async function getJson(path: string): Promise<unknown | null> {
    if (!path.startsWith("/api/v1/")) throw new MirrorNodeError(`unexpected path: ${path}`, null);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchFn(`${baseUrl}${path}`, { headers: { accept: "application/json" }, signal: controller.signal });
      if (response.status === 404) return null;
      if (!response.ok) throw new MirrorNodeError(`mirror node answered HTTP ${response.status} for ${path.split("?")[0]}`, response.status);
      return parseJsonExact(await response.text());
    } catch (error) {
      if (error instanceof MirrorNodeError) throw error;
      const reason = controller.signal.aborted ? `timeout after ${timeoutMs} ms` : "network error";
      throw new MirrorNodeError(`mirror node unreachable (${reason}) for ${path.split("?")[0]}`, null);
    } finally {
      clearTimeout(timer);
    }
  }

  function parse<S extends z.ZodType>(schema: S, value: unknown, what: string): z.output<S> {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new MirrorNodeError(`unexpected ${what} from the mirror node: ${parsed.error.issues[0]?.message}`, null);
    return parsed.data;
  }

  /** Follows `links.next` and concatenates one array field of every page. */
  async function collect<S extends z.ZodType<{ links?: { next?: string | null } | undefined }>, T>(
    firstPath: string,
    schema: S,
    pick: (page: z.output<S>) => T[],
    maxPages: number,
    what: string,
  ): Promise<{ items: T[]; next: string | null }> {
    const items: T[] = [];
    let path: string | null = firstPath;
    let pages = 0;
    while (path !== null && pages < maxPages) {
      const page = await getJson(path);
      if (page === null) return { items, next: null };
      const parsed: z.output<S> = parse(schema, page, what);
      items.push(...pick(parsed));
      path = parsed.links?.next ?? null;
      pages++;
    }
    return { items, next: path };
  }

  // Values are validated ids, timestamps and words; `:` stays as is (`timestamp=gt:<ts>`), as in the mirror node's own links.
  const query = (params: Record<string, string | number | undefined>): string => {
    const parts: string[] = [];
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined) parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v)).replace(/%3A/gi, ":")}`);
    }
    return parts.length > 0 ? `?${parts.join("&")}` : "";
  };

  /** An account by `0.0.x` or EVM address; null if it does not exist. */
  async function getAccount(idOrAddress: string): Promise<MirrorAccount | null> {
    checkIdOrAddress(idOrAddress, "account");
    const json = await getJson(`/api/v1/accounts/${idOrAddress}${query({ transactions: "false" })}`);
    if (json === null) return null;
    const a = parse(AccountResponseSchema, json, "account");
    const evm = a.evm_address && /^0x[0-9a-fA-F]{40}$/.test(a.evm_address) ? (a.evm_address.toLowerCase() as `0x${string}`) : null;
    return {
      account: a.account,
      evmAddress: evm,
      deleted: a.deleted ?? false,
      balanceTinybars: a.balance?.balance ?? 0n,
      tokens: (a.balance?.tokens ?? []).map((t) => ({ tokenId: t.token_id, balance: t.balance })),
    };
  }

  /** The EVM address of an account (what `payTo` resolves to for the I16 check); null if unknown. */
  async function getEvmAddress(accountId: string): Promise<`0x${string}` | null> {
    checkId(accountId, "account");
    return (await getAccount(accountId))?.evmAddress ?? null;
  }

  /** An account's balance of one token; null when the account is not associated with it. */
  async function getTokenBalance(accountId: string, tokenId: string): Promise<bigint | null> {
    checkId(accountId, "account");
    checkId(tokenId, "token");
    const json = await getJson(`/api/v1/accounts/${accountId}/tokens${query({ "token.id": tokenId, limit: 1 })}`);
    if (json === null) return null;
    const page = parse(TokenRelationshipsSchema, json, "token relationships");
    const relation = page.tokens.find((t) => t.token_id === tokenId);
    return relation ? relation.balance : null;
  }

  /** HIP-336 token allowances given by an owner, optionally for one spender and one token. */
  async function getTokenAllowances(
    ownerId: string,
    filter: { spenderId?: string; tokenId?: string; maxPages?: number } = {},
  ): Promise<TokenAllowance[]> {
    checkId(ownerId, "owner");
    if (filter.spenderId !== undefined) checkId(filter.spenderId, "spender");
    if (filter.tokenId !== undefined) checkId(filter.tokenId, "token");
    // The mirror node refuses `token.id` without `spender.id` (HTTP 400, verified on testnet, 3/12): filter here then.
    const serverTokenFilter = filter.spenderId !== undefined ? filter.tokenId : undefined;
    const path = `/api/v1/accounts/${ownerId}/allowances/tokens${query({ "spender.id": filter.spenderId, "token.id": serverTokenFilter, limit: 100 })}`;
    const { items } = await collect(path, AllowancesSchema, (p) => p.allowances, filter.maxPages ?? 5, "allowances");
    return items
      .filter((a) => filter.tokenId === undefined || a.token_id === filter.tokenId)
      .map((a) => ({ owner: a.owner, spender: a.spender, tokenId: a.token_id, amount: a.amount, amountGranted: a.amount_granted }));
  }

  /** Raw topic messages (one per chunk), after a consensus timestamp; `next` is the path of the next page. */
  async function getTopicMessages(
    topicId: string,
    options: PageOptions & { afterTimestamp?: string } = {},
  ): Promise<{ messages: RawTopicMessage[]; next: string | null }> {
    checkId(topicId, "topic");
    checkTimestamp(options.afterTimestamp);
    const path = `/api/v1/topics/${topicId}/messages${query({
      limit: options.limit ?? 100,
      order: options.order ?? "asc",
      timestamp: options.afterTimestamp ? `gt:${options.afterTimestamp}` : undefined,
    })}`;
    const { items, next } = await collect(path, TopicMessagesSchema, (p) => p.messages, options.maxPages ?? 5, "topic messages");
    return { messages: items as RawTopicMessage[], next };
  }

  /**
   * Whole messages of a topic, chunks joined, oldest first. Resume with
   * `afterTimestamp: result.resumeAfter` and dedupe by `sequenceNumber`.
   */
  async function readTopic(topicId: string, options: { afterTimestamp?: string; limit?: number; maxPages?: number } = {}): Promise<AssembleResult> {
    const { messages } = await getTopicMessages(topicId, { ...options, order: "asc" });
    const result = assembleChunks(messages);
    return { ...result, resumeAfter: result.resumeAfter ?? options.afterTimestamp ?? null };
  }

  /** The results of calls to a contract (by `0.0.x` or EVM address), newest first by default. */
  async function getContractResults(contractIdOrAddress: string, options: PageOptions = {}): Promise<ContractResult[]> {
    checkIdOrAddress(contractIdOrAddress, "contract");
    const path = `/api/v1/contracts/${contractIdOrAddress}/results${query({ limit: options.limit ?? 25, order: options.order ?? "desc" })}`;
    const { items } = await collect(
      path,
      z.object({ results: z.array(ContractResultSchema), links: LinksSchema }),
      (p) => p.results,
      options.maxPages ?? 1,
      "contract results",
    );
    return items.map(toContractResult);
  }

  /** One contract call by its transaction id (either form) or its EVM hash; null if unknown. */
  async function getContractResult(txIdOrHash: string): Promise<(ContractResult & { logs: ContractLog[] }) | null> {
    let ref: string;
    if (/^0x[0-9a-fA-F]{64}$/.test(txIdOrHash)) ref = txIdOrHash;
    else if (isTransactionId(txIdOrHash)) ref = toDashTransactionId(txIdOrHash);
    else throw new MirrorNodeError(`expected a transaction id or a 32-byte hash: ${txIdOrHash}`, null);
    const json = await getJson(`/api/v1/contracts/results/${ref}`);
    if (json === null) return null;
    const r = parse(ContractResultSchema.extend({ logs: z.array(LogSchema).optional() }), json, "contract result");
    return { ...toContractResult(r), logs: (r.logs ?? []).map((l) => toLog(l, r)) };
  }

  /** Event logs of a contract, oldest first by default; filter by `topic0` (pair it with `afterTimestamp`). */
  async function getContractLogs(
    contractIdOrAddress: string,
    options: PageOptions & { topic0?: string; afterTimestamp?: string } = {},
  ): Promise<ContractLog[]> {
    checkIdOrAddress(contractIdOrAddress, "contract");
    checkTimestamp(options.afterTimestamp);
    if (options.topic0 !== undefined && !/^0x[0-9a-fA-F]{64}$/.test(options.topic0)) throw new MirrorNodeError("topic0 must be 32 bytes", null);
    const path = `/api/v1/contracts/${contractIdOrAddress}/results/logs${query({
      topic0: options.topic0,
      timestamp: options.afterTimestamp ? `gt:${options.afterTimestamp}` : undefined,
      order: options.order ?? "asc",
      limit: options.limit ?? 100,
    })}`;
    const { items } = await collect(path, z.object({ logs: z.array(LogSchema), links: LinksSchema }), (p) => p.logs, options.maxPages ?? 5, "logs");
    return items.map((l) => toLog(l));
  }

  return {
    getJson,
    getAccount,
    getEvmAddress,
    getTokenBalance,
    getTokenAllowances,
    getTopicMessages,
    readTopic,
    getContractResults,
    getContractResult,
    getContractLogs,
  };
}

export type MirrorNodeClient = ReturnType<typeof createMirrorNodeClient>;
