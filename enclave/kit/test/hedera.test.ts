import { describe, expect, it } from "vitest";
import { createHederaOps } from "../src/hedera.ts";
import { createMachineKeys } from "../src/keys.ts";

const ACCOUNT = "0.0.7019029";
const credit = (id: string, at: string, tinybars: number) => ({
  transaction_id: id,
  consensus_timestamp: at,
  result: "SUCCESS",
  transfers: [
    { account: "0.0.9", amount: -tinybars },
    { account: ACCOUNT, amount: tinybars },
  ],
});

describe("the machine's funding line", () => {
  it("ignores a few tinybars sent first by anyone, and records the operator's 25 HBAR", async () => {
    const urls: string[] = [];
    const ops = createHederaOps({
      keys: await createMachineKeys(),
      fetch: async (url) => {
        urls.push(url);
        return new Response(JSON.stringify({ transactions: [credit("0.0.666-1796900000-000000001", "1796900000.000000001", 5), credit("0.0.7019001-1796900100-000000002", "1796900100.000000002", 2_500_000_000)] }), { status: 200 });
      },
    });
    expect(await ops.findFunding(ACCOUNT)).toEqual({ txId: "0.0.7019001-1796900100-000000002", tinybars: 2_500_000_000n, at: 1_796_900_100 });
    expect(urls.find((u) => u.includes("/api/v1/transactions?"))).toContain("order=asc");
  });

  it("starts at the account's creation, as testnet's mirror node needs (an unbounded query gets an empty page)", async () => {
    const urls: string[] = [];
    const ops = createHederaOps({
      keys: await createMachineKeys(),
      fetch: async (url) => {
        urls.push(url);
        if (url.includes(`/api/v1/accounts/${ACCOUNT}`)) return Response.json({ account: ACCOUNT, created_timestamp: "1796900100.000000002" });
        // testnet's answer to `order=asc` without a start: nothing, and a link that starts in 2024
        if (!url.includes("timestamp=gte:1796900100.000000002")) {
          return Response.json({ transactions: [], links: { next: `/api/v1/transactions?account.id=${ACCOUNT}&order=asc&timestamp=gt:1711996520.644859296` } });
        }
        return Response.json({ transactions: [credit("0.0.7019001-1796900100-000000002", "1796900100.000000002", 2_500_000_000)], links: { next: null } });
      },
    });
    expect(await ops.findFunding(ACCOUNT)).toEqual({ txId: "0.0.7019001-1796900100-000000002", tinybars: 2_500_000_000n, at: 1_796_900_100 });
    expect(urls.some((u) => u.includes("timestamp=gte:1796900100.000000002"))).toBe(true);
  });

  it("without a creation time it reads from the beginning, as before", async () => {
    const urls: string[] = [];
    const ops = createHederaOps({
      keys: await createMachineKeys(),
      fetch: async (url) => {
        urls.push(url);
        if (url.includes("/api/v1/accounts/")) return new Response("{}", { status: 404 });
        return Response.json({ transactions: [credit("0.0.7019001-1796900100-000000002", "1796900100.000000002", 2_500_000_000)] });
      },
    });
    expect(await ops.findFunding(ACCOUNT)).toEqual({ txId: "0.0.7019001-1796900100-000000002", tinybars: 2_500_000_000n, at: 1_796_900_100 });
    expect(urls.find((u) => u.includes("/api/v1/transactions?"))).not.toContain("timestamp=");
  });

  it("finds nothing while only small gifts arrived", async () => {
    const ops = createHederaOps({ keys: await createMachineKeys(), fetch: async () => new Response(JSON.stringify({ transactions: [credit("0.0.666-1796900000-000000001", "1796900000.000000001", 5)] }), { status: 200 }) });
    expect(await ops.findFunding(ACCOUNT)).toBeNull();
  });
});
