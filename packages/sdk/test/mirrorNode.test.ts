import { describe, expect, it } from "vitest";
import { bytesToBase64 } from "../src/hcs.ts";
import type { FetchLike } from "../src/jsonRpc.ts";
import { MirrorNodeError, createMirrorNodeClient, parseJsonExact } from "../src/mirrorNode.ts";

const BASE = "https://mirror.example";

/** A fake mirror node: path+query → JSON text (or a status). Records every URL asked. */
function fakeMirror(routes: Record<string, string | number>) {
  const asked: string[] = [];
  const fetch: FetchLike = async (url) => {
    asked.push(url);
    const route = routes[url.slice(BASE.length)];
    if (route === undefined) return new Response('{"_status":{"messages":[{"message":"Not found"}]}}', { status: 404 });
    if (typeof route === "number") return new Response("{}", { status: route });
    return new Response(route, { status: 200 });
  };
  return { client: createMirrorNodeClient({ baseUrl: `${BASE}/`, fetch }), asked };
}

describe("exact JSON", () => {
  it("keeps integers above 2^53 as bigint, and small ones as numbers", () => {
    const parsed = parseJsonExact('{"big":90071992547409931,"small":42,"neg":-90071992547409931,"float":1.5}') as Record<string, unknown>;
    expect(parsed["big"]).toBe(90071992547409931n);
    expect(parsed["neg"]).toBe(-90071992547409931n);
    expect(parsed["small"]).toBe(42);
    expect(parsed["float"]).toBe(1.5);
  });
});

describe("accounts and tokens", () => {
  // Raw text: a JS number literal above 2^53 would already be rounded before reaching the parser.
  const account =
    '{"account":"0.0.7019501","evm_address":"0x1F9840A85D5AF5BF1D1762F925BDADDC4201F984","deleted":false,' +
    '"balance":{"balance":90071992547409931,"timestamp":"1796457600.000000000","tokens":[{"token_id":"0.0.429274","balance":2710000}]},' +
    '"key":{"_type":"ECDSA_SECP256K1","key":"02aa"}}';

  it("reads an account exactly, without its transaction list", async () => {
    const { client, asked } = fakeMirror({ "/api/v1/accounts/0.0.7019501?transactions=false": account });
    const result = await client.getAccount("0.0.7019501");
    expect(asked).toEqual([`${BASE}/api/v1/accounts/0.0.7019501?transactions=false`]);
    expect(result).toEqual({
      account: "0.0.7019501",
      evmAddress: "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
      deleted: false,
      balanceTinybars: 90071992547409931n,
      tokens: [{ tokenId: "0.0.429274", balance: 2710000n }],
    });
    expect(await client.getEvmAddress("0.0.7019501")).toBe("0x1f9840a85d5af5bf1d1762f925bdaddc4201f984");
  });

  it("returns null for an unknown account", async () => {
    const { client } = fakeMirror({});
    expect(await client.getAccount("0.0.1")).toBeNull();
    expect(await client.getEvmAddress("0.0.1")).toBeNull();
  });

  it("reads one token balance, null when not associated", async () => {
    const { client } = fakeMirror({
      "/api/v1/accounts/0.0.7019501/tokens?token.id=0.0.429274&limit=1": JSON.stringify({
        tokens: [{ token_id: "0.0.429274", balance: 2710000, decimals: 6 }],
        links: { next: null },
      }),
      "/api/v1/accounts/0.0.7019501/tokens?token.id=0.0.5449&limit=1": JSON.stringify({ tokens: [], links: { next: null } }),
    });
    expect(await client.getTokenBalance("0.0.7019501", "0.0.429274")).toBe(2_710_000n);
    expect(await client.getTokenBalance("0.0.7019501", "0.0.5449")).toBeNull();
  });

  const allowance = (spender: string, tokenId: string, amount: number) => ({
    owner: "0.0.7019100",
    spender,
    token_id: tokenId,
    amount,
    amount_granted: 14000000,
    timestamp: { from: "1796425800.000000000", to: null },
  });

  it("follows pages of allowances, filtering a token here when no spender is given", async () => {
    // The mirror node answers HTTP 400 to token.id without spender.id (verified on testnet, 3/12).
    const { client, asked } = fakeMirror({
      "/api/v1/accounts/0.0.7019100/allowances/tokens?limit=100": JSON.stringify({
        allowances: [allowance("0.0.7019502", "0.0.5449", 13500000), allowance("0.0.7019502", "0.0.429274", 2710000)],
        links: { next: "/api/v1/accounts/0.0.7019100/allowances/tokens?limit=100&spender.id=gt:0.0.7019502" },
      }),
      "/api/v1/accounts/0.0.7019100/allowances/tokens?limit=100&spender.id=gt:0.0.7019502": JSON.stringify({
        allowances: [allowance("0.0.7019602", "0.0.5449", 0)],
        links: { next: null },
      }),
    });
    const all = await client.getTokenAllowances("0.0.7019100", { tokenId: "0.0.5449" });
    expect(all.map((a) => [a.spender, a.tokenId, a.amount])).toEqual([
      ["0.0.7019502", "0.0.5449", 13_500_000n],
      ["0.0.7019602", "0.0.5449", 0n],
    ]);
    expect(asked).toHaveLength(2);
  });

  it("sends the token filter together with a spender", async () => {
    const { client } = fakeMirror({
      "/api/v1/accounts/0.0.7019100/allowances/tokens?spender.id=0.0.7019502&token.id=0.0.5449&limit=100": JSON.stringify({
        allowances: [allowance("0.0.7019502", "0.0.5449", 13500000)],
        links: { next: null },
      }),
    });
    const one = await client.getTokenAllowances("0.0.7019100", { spenderId: "0.0.7019502", tokenId: "0.0.5449" });
    expect(one).toEqual([{ owner: "0.0.7019100", spender: "0.0.7019502", tokenId: "0.0.5449", amount: 13_500_000n, amountGranted: 14_000_000n }]);
  });
});

describe("topic messages", () => {
  const encode = (text: string) => bytesToBase64(new TextEncoder().encode(text));
  const raw = (seq: number, text: string, chunk?: { number: number; total: number }) => ({
    consensus_timestamp: `17964576${String(seq).padStart(2, "0")}.000000000`,
    sequence_number: seq,
    message: encode(text),
    payer_account_id: "0.0.7019501",
    running_hash: "AAAA",
    running_hash_version: 3,
    topic_id: "0.0.7019503",
    chunk_info: chunk
      ? { ...chunk, initial_transaction_id: { account_id: "0.0.7019501", transaction_valid_start: "1796457599.000000000", nonce: 0, scheduled: false } }
      : null,
  });

  it("pages after a timestamp and joins chunks", async () => {
    const { client, asked } = fakeMirror({
      "/api/v1/topics/0.0.7019503/messages?limit=2&order=asc&timestamp=gt:1796457599.000000000": JSON.stringify({
        messages: [raw(1, "one"), raw(2, '{"a":', { number: 1, total: 2 })],
        links: { next: "/api/v1/topics/0.0.7019503/messages?limit=2&order=asc&timestamp=gt:1796457602.000000000" },
      }),
      "/api/v1/topics/0.0.7019503/messages?limit=2&order=asc&timestamp=gt:1796457602.000000000": JSON.stringify({
        messages: [raw(3, "1}", { number: 2, total: 2 })],
        links: { next: null },
      }),
    });
    const result = await client.readTopic("0.0.7019503", { afterTimestamp: "1796457599.000000000", limit: 2 });
    expect(asked).toHaveLength(2);
    expect(result.messages.map((m) => [m.sequenceNumber, new TextDecoder().decode(m.bytes)])).toEqual([
      [1, "one"],
      [2, '{"a":1}'],
    ]);
    expect(result.incompleteChunks).toBe(0);
    expect(result.resumeAfter).toBe("1796457603.000000000");
  });

  it("keeps the caller's cursor when there is nothing new", async () => {
    const { client } = fakeMirror({
      "/api/v1/topics/0.0.7019503/messages?limit=100&order=asc&timestamp=gt:1796457699.000000000": JSON.stringify({
        messages: [],
        links: { next: null },
      }),
    });
    const result = await client.readTopic("0.0.7019503", { afterTimestamp: "1796457699.000000000" });
    expect(result).toEqual({ messages: [], resumeAfter: "1796457699.000000000", incompleteChunks: 0 });
  });

  it("stops after maxPages and returns the next path", async () => {
    const page = (next: string | null) => JSON.stringify({ messages: [raw(1, "x")], links: { next } });
    const { client } = fakeMirror({
      "/api/v1/topics/0.0.7019503/messages?limit=100&order=asc": page("/api/v1/topics/0.0.7019503/messages?page=2"),
      "/api/v1/topics/0.0.7019503/messages?page=2": page("/api/v1/topics/0.0.7019503/messages?page=3"),
    });
    const result = await client.getTopicMessages("0.0.7019503", { maxPages: 2 });
    expect(result.messages).toHaveLength(2);
    expect(result.next).toBe("/api/v1/topics/0.0.7019503/messages?page=3");
  });
});

describe("contracts", () => {
  // A list item has no `result` nor `status`; the detail has them (verified on testnet, 3/12).
  const listItem = {
    contract_id: "0.0.7019502",
    from: "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
    to: "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4",
    function_parameters: "0x12345678",
    gas_used: 84000,
    hash: `0x${"ab".repeat(32)}`,
    timestamp: "1796458800.000000000",
    error_message: "0x08c379a0",
  };
  const detail = { ...listItem, result: "CONTRACT_REVERT_EXECUTED", status: "0x0" };
  const log = {
    address: "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4",
    contract_id: "0.0.7019502",
    data: "0x",
    index: 0,
    topics: [`0x${"11".repeat(32)}`],
    timestamp: "1796457605.000000000",
    transaction_hash: `0x${"cd".repeat(32)}`,
  };

  it("reads results, one result by transaction id (either form), and logs", async () => {
    // Logs inside a detail have no timestamp nor transaction hash: they come from the result.
    const { timestamp: _t, transaction_hash: _h, ...detailLog } = log;
    const { client, asked } = fakeMirror({
      "/api/v1/contracts/0.0.7019502/results?limit=25&order=desc": JSON.stringify({ results: [listItem], links: { next: null } }),
      "/api/v1/contracts/results/0.0.7019501-1796458800-000000000": JSON.stringify({ ...detail, logs: [detailLog] }),
      [`/api/v1/contracts/0.0.7019502/results/logs?topic0=0x${"11".repeat(32)}&timestamp=gt:1796457600.000000000&order=asc&limit=100`]:
        JSON.stringify({ logs: [log], links: { next: null } }),
    });
    const results = await client.getContractResults("0.0.7019502");
    expect(results[0]).toMatchObject({ result: null, status: null, gasUsed: 84000n, errorMessage: "0x08c379a0" });
    const one = await client.getContractResult("0.0.7019501@1796458800.000000000");
    expect(one).toMatchObject({ result: "CONTRACT_REVERT_EXECUTED", status: "0x0" });
    expect(one?.logs[0]).toMatchObject({ consensusTimestamp: "1796458800.000000000", transactionHash: `0x${"ab".repeat(32)}` });
    expect(asked[1]).toBe(`${BASE}/api/v1/contracts/results/0.0.7019501-1796458800-000000000`);
    const logs = await client.getContractLogs("0.0.7019502", { topic0: `0x${"11".repeat(32)}`, afterTimestamp: "1796457600.000000000" });
    expect(logs[0]).toMatchObject({ contractId: "0.0.7019502", index: 0, consensusTimestamp: "1796457605.000000000" });
    expect(await client.getContractResult(`0x${"ef".repeat(32)}`)).toBeNull();
  });
});

describe("errors", () => {
  it("refuses bad ids before asking anything", async () => {
    const { client, asked } = fakeMirror({});
    await expect(client.getAccount("0.0.1/../../x")).rejects.toThrow(MirrorNodeError);
    await expect(client.getTopicMessages("0.0.7", { afterTimestamp: "yesterday" })).rejects.toThrow(MirrorNodeError);
    await expect(client.getContractResult("0xabc")).rejects.toThrow(MirrorNodeError);
    await expect(client.getContractLogs("0.0.7", { topic0: "0x1" })).rejects.toThrow(MirrorNodeError);
    expect(asked).toHaveLength(0);
  });

  it("reports HTTP errors, timeouts and unexpected shapes", async () => {
    const { client } = fakeMirror({ "/api/v1/accounts/0.0.5?transactions=false": 503, "/api/v1/accounts/0.0.6?transactions=false": '{"nope":1}' });
    const error = (await client.getAccount("0.0.5").catch((e: unknown) => e)) as MirrorNodeError;
    expect(error).toBeInstanceOf(MirrorNodeError);
    expect(error.status).toBe(503);
    await expect(client.getAccount("0.0.6")).rejects.toThrow(/unexpected account/);
    const hanging = createMirrorNodeClient({
      baseUrl: BASE,
      timeoutMs: 20,
      fetch: (_url, init) =>
        new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))),
    });
    await expect(hanging.getAccount("0.0.5")).rejects.toThrow(/timeout after 20 ms/);
  });
});
