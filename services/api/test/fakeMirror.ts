/**
 * A fake Hedera mirror node for the tests: it answers the REST paths the indexer uses, with
 * responses shaped like the ones recorded from the public testnet mirror node on 2026-12-03
 * (`fixtures/recorded/`, third-party contents replaced by neutral values). Each record is the
 * recorded object with our values put in, so the indexer parses real shapes.
 *
 * It filters like the mirror node does: `timestamp=gt:`/`gte:`, `account.id`,
 * `transactiontype`, `result`, `spender.id`, `order`, `limit` (with a `links.next` page).
 */
import { encodeAbiParameters, encodeEventTopics, type Abi, type AbiEvent } from "viem";
import { base64ToBytes, bytesToBase64, toLongZeroAddress } from "@am/sdk";
import recordedAccount from "./fixtures/recorded/account.json" with { type: "json" };
import recordedAllowances from "./fixtures/recorded/allowances.json" with { type: "json" };
import recordedContract from "./fixtures/recorded/contract.json" with { type: "json" };
import recordedLogs from "./fixtures/recorded/contract-logs.json" with { type: "json" };
import recordedMessages from "./fixtures/recorded/topic-messages.json" with { type: "json" };
import recordedToken from "./fixtures/recorded/token.json" with { type: "json" };
import recordedTransactions from "./fixtures/recorded/transactions-consensuscreatetopic.json" with { type: "json" };

type Json = Record<string, unknown>;

const LOG_TEMPLATE = recordedLogs.logs[0] as Json;
const MESSAGE_TEMPLATE = recordedMessages.messages[0] as Json;
const TX_TEMPLATE = recordedTransactions.transactions[0] as Json;

type Account = { id: string; evm: string; createdTimestamp: string; tinybars: bigint };
type Transaction = Json & { consensus_timestamp: string; transaction_id: string; name: string; result: string; involves: string[] };

/** `seconds.nanos` → comparable bigint. */
function tsKey(ts: string): bigint {
  const [s = "0", n = "0"] = ts.split(".");
  return BigInt(s) * 1_000_000_000n + BigInt(n.padEnd(9, "0"));
}

function filterTimestamp<T>(items: T[], ts: (t: T) => string, params: URLSearchParams): T[] {
  let out = items;
  for (const value of params.getAll("timestamp")) {
    const [op, raw] = value.includes(":") ? (value.split(":") as [string, string]) : ["eq", value];
    const bound = tsKey(raw);
    out = out.filter((item) => {
      const k = tsKey(ts(item));
      return op === "gt" ? k > bound : op === "gte" ? k >= bound : op === "lt" ? k < bound : op === "lte" ? k <= bound : k === bound;
    });
  }
  return out;
}

export class FakeMirror {
  readonly requests: string[] = [];
  /** When set, every request answers this HTTP status (to test failures). */
  failWith: number | null = null;
  /** When set, the requests whose path it matches answer 503 (one entity's failure). */
  failWhen: ((path: string) => boolean) | null = null;
  private readonly logs = new Map<string, Json[]>();
  private readonly messages = new Map<string, Json[]>();
  private readonly accounts: Account[] = [];
  private readonly contracts = new Map<string, string>();
  private readonly transactions: Transaction[] = [];
  private readonly allowances: Json[] = [];
  private readonly tokens = new Map<string, Json>();
  /**
   * The settlement of every revenue line written on a ledger topic (the settlement audit reads it
   * by its id): by default each one is settled honestly, its payer's USDC credited to the account
   * that wrote the line, summed per transaction. A test changes or removes one with
   * `setSettlement` / `dropSettlement`. Only `GET /api/v1/transactions/<id>` serves them.
   */
  private readonly settlements = new Map<string, Json>();
  private readonly dropped = new Set<string>();

  // ---------------------------------------------------------------- writing the world

  /** Replaces the settlement of `txId` (what the mirror node shows for it). */
  setSettlement(txId: string, settlement: { result?: string; credits: Array<{ account: string; amount: bigint; tokenId?: string }>; debits?: Array<{ account: string; amount: bigint }> }): void {
    this.dropped.delete(txId);
    this.settlements.set(txId, {
      ...TX_TEMPLATE,
      transaction_id: txId,
      name: "CRYPTOTRANSFER",
      result: settlement.result ?? "SUCCESS",
      token_transfers: [
        ...(settlement.debits ?? []).map((d) => ({ token_id: "0.0.429274", account: d.account, amount: -Number(d.amount), is_approval: false })),
        ...settlement.credits.map((c) => ({ token_id: c.tokenId ?? "0.0.429274", account: c.account, amount: Number(c.amount), is_approval: false })),
      ],
    });
  }

  /** The mirror node does not know `txId` (a settlement that never happened). */
  dropSettlement(txId: string): void {
    this.dropped.add(txId);
  }

  #settleLine(json: unknown, payer: string, timestamp: string): void {
    const line = typeof json === "object" && json !== null && (json as { type?: unknown }).type === "ledger-line" ? (json as { line?: Record<string, unknown> }).line : undefined;
    if (!line || line.kind !== "revenue" || typeof line.txId !== "string" || typeof line.counterparty !== "string" || typeof line.amount !== "string") return;
    const previous = this.settlements.get(line.txId);
    const amount = BigInt(line.amount) + BigInt(((previous?.token_transfers as Json[] | undefined)?.find((t) => t.account === payer)?.amount as number | undefined) ?? 0);
    this.settlements.set(line.txId, {
      ...TX_TEMPLATE,
      consensus_timestamp: timestamp,
      transaction_id: line.txId,
      name: "CRYPTOTRANSFER",
      result: "SUCCESS",
      token_transfers: [
        { token_id: "0.0.429274", account: line.counterparty, amount: -Number(amount), is_approval: false },
        { token_id: "0.0.429274", account: payer, amount: Number(amount), is_approval: false },
      ],
    });
  }

  addAccount(id: string, evm: string, createdTimestamp: string, tinybars: bigint): void {
    this.accounts.push({ id, evm: evm.toLowerCase(), createdTimestamp, tinybars });
  }

  setBalance(id: string, tinybars: bigint): void {
    const a = this.accounts.find((x) => x.id === id);
    if (a) a.tinybars = tinybars;
  }

  addContract(id: string, address: string): void {
    this.contracts.set(address.toLowerCase(), id);
  }

  /** An event of `abi`, emitted by `contract` (its `0.0.x` id) at `timestamp`. */
  addEvent(contract: { id: string; address: string }, abi: Abi, eventName: string, args: Record<string, unknown>, timestamp: string, index = 0): void {
    const event = abi.find((x): x is AbiEvent => x.type === "event" && x.name === eventName);
    if (!event) throw new Error(`no event ${eventName}`);
    const topics = encodeEventTopics({ abi: [event], eventName, args } as never) as string[];
    const dataInputs = event.inputs.filter((i) => !i.indexed);
    const data = encodeAbiParameters(dataInputs, dataInputs.map((i) => args[i.name!]) as never);
    const log: Json = {
      ...LOG_TEMPLATE,
      address: contract.address.toLowerCase(),
      contract_id: contract.id,
      root_contract_id: contract.id,
      data,
      index,
      topics,
      timestamp,
      transaction_hash: `0x${tsKey(timestamp).toString(16).padStart(64, "0")}`,
    };
    for (const key of [contract.id, contract.address.toLowerCase()]) this.logs.set(key, [...(this.logs.get(key) ?? []), log]);
  }

  /** A whole message on a topic (one chunk). */
  addMessage(topicId: string, json: unknown, timestamp: string, payer: string): void {
    this.#settleLine(json, payer, timestamp);
    const list = this.messages.get(topicId) ?? [];
    const text = typeof json === "string" ? json : JSON.stringify(json);
    list.push({
      ...MESSAGE_TEMPLATE,
      chunk_info: { initial_transaction_id: { account_id: payer, nonce: 0, scheduled: false, transaction_valid_start: timestamp }, number: 1, total: 1 },
      consensus_timestamp: timestamp,
      message: bytesToBase64(new TextEncoder().encode(text)),
      payer_account_id: payer,
      sequence_number: list.length + 1,
      topic_id: topicId,
    });
    this.messages.set(topicId, list);
  }

  /** Rewrites the JSON of a message already added (a test changes the fixture before the first read). */
  editMessage(topicId: string, sequence: number, edit: (json: Json) => unknown): void {
    const message = this.messages.get(topicId)?.[sequence - 1];
    if (!message) throw new Error(`no message ${sequence} on ${topicId}`);
    const json = JSON.parse(new TextDecoder().decode(base64ToBytes(message.message as string))) as Json;
    message.message = bytesToBase64(new TextEncoder().encode(JSON.stringify(edit(json))));
  }

  /** A topic created by `payer` (its CONSENSUSCREATETOPIC transaction). */
  addTopicCreation(topicId: string, payer: string, timestamp: string): void {
    const [s, n] = timestamp.split(".") as [string, string];
    this.transactions.push({
      ...TX_TEMPLATE,
      consensus_timestamp: timestamp,
      entity_id: topicId,
      name: "CONSENSUSCREATETOPIC",
      result: "SUCCESS",
      transaction_id: `${payer}-${Number(s) - 2}-${n}`,
      valid_start_timestamp: `${Number(s) - 2}.${n}`,
      token_transfers: [],
      transfers: [
        { account: "0.0.802", amount: 1000000, is_approval: false },
        { account: payer, amount: -1000000, is_approval: false },
      ],
      involves: [payer],
    });
  }

  /** A token transfer from one account to another (a CRYPTOTRANSFER). */
  addTokenTransfer(tokenId: string, from: string, to: string, amount: bigint, timestamp: string): void {
    const [s, n] = timestamp.split(".") as [string, string];
    this.transactions.push({
      ...TX_TEMPLATE,
      consensus_timestamp: timestamp,
      entity_id: null,
      name: "CRYPTOTRANSFER",
      result: "SUCCESS",
      transaction_id: `${from}-${Number(s) - 2}-${n}`,
      valid_start_timestamp: `${Number(s) - 2}.${n}`,
      token_transfers: [
        { token_id: tokenId, account: from, amount: -Number(amount), is_approval: false },
        { token_id: tokenId, account: to, amount: Number(amount), is_approval: false },
      ],
      involves: [from, to],
    });
  }

  addAllowance(owner: string, spender: string, tokenId: string, amount: bigint, granted: bigint): void {
    this.allowances.push({ amount: Number(amount), amount_granted: Number(granted), owner, spender, timestamp: { from: "1796000000.000000000", to: null }, token_id: tokenId });
  }

  addToken(tokenId: string, symbol: string, decimals: number): void {
    this.tokens.set(tokenId, { ...recordedToken, token_id: tokenId, symbol, decimals: String(decimals) });
  }

  // ---------------------------------------------------------------- answering

  readonly fetch = async (input: string): Promise<Response> => {
    const url = new URL(input);
    this.requests.push(`${url.pathname}${url.search}`);
    if (this.failWith !== null) return new Response(JSON.stringify({ _status: { messages: [{ message: "fake failure" }] } }), { status: this.failWith });
    if (this.failWhen?.(`${url.pathname}${url.search}`)) return new Response(JSON.stringify({ _status: { messages: [{ message: "fake failure" }] } }), { status: 503 });
    const body = this.answer(url);
    if (body === null) return new Response(JSON.stringify({ _status: { messages: [{ message: "Not found" }] } }), { status: 404 });
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };

  private answer(url: URL): unknown | null {
    const p = url.pathname;
    const q = url.searchParams;
    let m: RegExpExecArray | null;
    if ((m = /^\/api\/v1\/contracts\/([^/]+)\/results\/logs$/.exec(p))) {
      let logs = filterTimestamp(this.logs.get(m[1]!.toLowerCase()) ?? [], (l) => String(l.timestamp), q);
      logs = [...logs].sort((a, b) => Number(tsKey(String(a.timestamp)) - tsKey(String(b.timestamp))) || Number(a.index) - Number(b.index));
      if (q.get("order") === "desc") logs.reverse();
      return { logs, links: { next: null } };
    }
    if ((m = /^\/api\/v1\/topics\/([^/]+)\/messages$/.exec(p))) {
      const all = filterTimestamp(this.messages.get(m[1]!) ?? [], (x) => String(x.consensus_timestamp), q);
      const limit = Number(q.get("limit") ?? 100);
      const page = all.slice(0, limit);
      const last = page[page.length - 1];
      const next = all.length > limit && last ? `/api/v1/topics/${m[1]}/messages?limit=${limit}&order=asc&timestamp=gt:${String(last.consensus_timestamp)}` : null;
      return { messages: page, links: { next } };
    }
    if ((m = /^\/api\/v1\/accounts\/([^/]+)\/allowances\/tokens$/.exec(p))) {
      const owner = m[1]!;
      const spender = q.get("spender.id");
      const allowances = this.allowances.filter((a) => a.owner === owner && (spender === null || a.spender === spender));
      return { ...recordedAllowances, allowances, links: { next: null } };
    }
    if ((m = /^\/api\/v1\/accounts\/([^/]+)$/.exec(p))) {
      const ref = m[1]!.toLowerCase();
      const a = this.accounts.find((x) => x.id === ref || x.evm === ref);
      if (!a) return null;
      return {
        ...recordedAccount,
        account: a.id,
        alias: null,
        evm_address: a.evm,
        created_timestamp: a.createdTimestamp,
        balance: { balance: Number(a.tinybars), timestamp: a.createdTimestamp, tokens: [] },
        transactions: [],
        links: { next: null },
      };
    }
    if ((m = /^\/api\/v1\/contracts\/(0x[0-9a-fA-F]{40})$/.exec(p))) {
      const id = this.contracts.get(m[1]!.toLowerCase());
      if (!id) return null;
      return { ...recordedContract, contract_id: id, evm_address: m[1]!.toLowerCase() };
    }
    if ((m = /^\/api\/v1\/tokens\/([^/]+)$/.exec(p))) return this.tokens.get(m[1]!) ?? null;
    if ((m = /^\/api\/v1\/transactions\/([^/]+)$/.exec(p))) {
      const id = m[1]!;
      if (this.dropped.has(id)) return null;
      const listed = this.transactions.filter((t) => t.transaction_id === id).map(({ involves: _involves, ...rest }) => rest);
      const settled = this.settlements.get(id);
      const all = [...listed, ...(settled ? [settled] : [])];
      return all.length === 0 ? null : { transactions: all };
    }
    if (p === "/api/v1/transactions") {
      const account = q.get("account.id");
      const type = q.get("transactiontype");
      const result = q.get("result");
      let txs = this.transactions.filter(
        (t) =>
          (account === null || t.involves.includes(account)) &&
          (type === null || t.name === type.toUpperCase()) &&
          (result === null || t.result === result.toUpperCase()),
      );
      txs = filterTimestamp(txs, (t) => t.consensus_timestamp, q);
      txs.sort((a, b) => Number(tsKey(a.consensus_timestamp) - tsKey(b.consensus_timestamp)));
      if (q.get("order") === "desc") txs.reverse();
      const limit = Number(q.get("limit") ?? 25);
      const page = txs.slice(0, limit).map(({ involves: _involves, ...rest }) => rest);
      const last = page[page.length - 1];
      const params = new URLSearchParams(q);
      params.delete("timestamp");
      const next = txs.length > limit && last ? `/api/v1/transactions?${params.toString().replace(/%3A/g, ":")}&timestamp=gt:${last.consensus_timestamp}` : null;
      return { transactions: page, links: { next } };
    }
    return null;
  }
}

/** The long-zero address of an id, for a contract created by its own id. */
export const longZero = (id: string): string => toLongZeroAddress(id);
