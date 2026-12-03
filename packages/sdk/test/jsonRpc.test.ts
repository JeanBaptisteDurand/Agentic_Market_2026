import { describe, expect, it } from "vitest";
import {
  JsonRpcError,
  PUBLIC_RELAYS,
  RelayUnavailableError,
  createJsonRpcClient,
  serverRelays,
  type FetchLike,
} from "../src/jsonRpc.ts";

type Behaviour = "ok" | "http500" | "http429" | "garbage" | "hang" | "throw" | "revert" | "rateLimited";

/** A fake fetch: each relay URL gets a behaviour; every call is recorded. */
function fakeRelays(behaviours: Record<string, Behaviour>, result: unknown = "0x128") {
  const calls: Array<{ url: string; body: { method: string; params: unknown[]; id: number; jsonrpc: string } }> = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, body: JSON.parse(String(init?.body)) });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    switch (behaviours[url] ?? "ok") {
      case "ok":
        return json({ jsonrpc: "2.0", id: 1, result });
      case "http500":
        return json({ error: "down" }, 500);
      case "http429":
        return json({ error: "slow down" }, 429);
      case "garbage":
        return new Response("<html>bad gateway</html>", { status: 200 });
      case "throw":
        throw new TypeError("fetch failed");
      case "revert":
        return json({ jsonrpc: "2.0", id: 1, error: { code: 3, message: "execution reverted", data: "0x08c379a0" } });
      case "rateLimited":
        return json({ jsonrpc: "2.0", id: 1, error: { code: -32005, message: "limit exceeded" } });
      case "hang":
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        });
    }
  };
  return { fetch, calls };
}

const A = "https://relay-a.example/api";
const B = "https://relay-b.example/v1/SECRET-KEY-IN-PATH";
const C = "https://relay-c.example";

describe("JSON-RPC client", () => {
  it("uses the first relay when it answers, with a JSON-RPC 2.0 body", async () => {
    const { fetch, calls } = fakeRelays({});
    const rpc = createJsonRpcClient({ relays: [A, B, C], fetch });
    expect(await rpc.chainId()).toBe(296);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(A);
    expect(calls[0]!.body).toMatchObject({ jsonrpc: "2.0", method: "eth_chainId", params: [] });
  });

  it("falls back in order on HTTP errors, rate limits, garbage, network errors and timeouts", async () => {
    for (const failure of ["http500", "http429", "garbage", "throw", "hang", "rateLimited"] as const) {
      const { fetch, calls } = fakeRelays({ [A]: failure });
      const rpc = createJsonRpcClient({ relays: [A, B, C], fetch, timeoutMs: 20 });
      expect(await rpc.chainId(), failure).toBe(296);
      expect(calls.map((c) => c.url), failure).toEqual([A, B]);
    }
  });

  it("does not fall back on a revert: it is an answer", async () => {
    const { fetch, calls } = fakeRelays({ [A]: "revert" });
    const rpc = createJsonRpcClient({ relays: [A, B, C], fetch });
    const error = await rpc.ethCall({ to: "0x0000000000000000000000000000000000159398", data: "0x" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(JsonRpcError);
    expect((error as JsonRpcError).code).toBe(3);
    expect((error as JsonRpcError).data).toBe("0x08c379a0");
    expect(calls).toHaveLength(1);
  });

  it("says which relays failed, by label or host, never with the keyed path", async () => {
    const { fetch } = fakeRelays({ [A]: "http500", [B]: "throw", [C]: "hang" });
    const rpc = createJsonRpcClient({ relays: [{ url: A, label: "hashio" }, B, C], fetch, timeoutMs: 20 });
    const error = (await rpc.chainId().catch((e: unknown) => e)) as RelayUnavailableError;
    expect(error).toBeInstanceOf(RelayUnavailableError);
    expect(error.attempts).toEqual([
      { relay: "hashio", reason: "HTTP 500" },
      { relay: "relay-b.example", reason: "network error" },
      { relay: "relay-c.example", reason: "timeout after 20 ms" },
    ]);
    expect(error.message).not.toContain("SECRET-KEY-IN-PATH");
  });

  it("reads eth_call, block number and balance", async () => {
    const { fetch, calls } = fakeRelays({}, "0x00000000000000000000000000000000000000000000000000000000000000AB");
    const rpc = createJsonRpcClient({ relays: [A], fetch });
    expect(await rpc.ethCall({ to: "0x0000000000000000000000000000000000159398", data: "0x12345678" })).toBe(
      "0x00000000000000000000000000000000000000000000000000000000000000ab",
    );
    expect(calls[0]!.body.params).toEqual([{ to: "0x0000000000000000000000000000000000159398", data: "0x12345678" }, "latest"]);
    const numbers = createJsonRpcClient({ relays: [A], fetch: fakeRelays({}, "0x1f").fetch });
    expect(await numbers.blockNumber()).toBe(31n);
    expect(await numbers.getBalance("0x0000000000000000000000000000000000001549")).toBe(31n);
  });

  it("refuses malformed results", async () => {
    const rpc = createJsonRpcClient({ relays: [A], fetch: fakeRelays({}, "not hex").fetch });
    await expect(rpc.blockNumber()).rejects.toThrow(JsonRpcError);
    await expect(rpc.ethCall({ to: "0x0000000000000000000000000000000000159398", data: "0x" })).rejects.toThrow(JsonRpcError);
  });

  it("lists the default relays: no key for user machines, the backup only on the server", () => {
    expect(PUBLIC_RELAYS.map((r) => (typeof r === "string" ? r : r.label))).toEqual(["hashio", "thirdweb"]);
    expect(serverRelays("https://backup.example/v1/k").map((r) => (typeof r === "string" ? r : r.label))).toEqual([
      "hashio",
      "backup",
      "thirdweb",
    ]);
    expect(serverRelays(undefined)).toHaveLength(2);
    expect(() => createJsonRpcClient({ relays: [] })).toThrow();
  });
});
