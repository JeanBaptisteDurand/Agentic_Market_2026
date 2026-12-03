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
    expect(urls[0]).toContain("order=asc");
  });

  it("finds nothing while only small gifts arrived", async () => {
    const ops = createHederaOps({ keys: await createMachineKeys(), fetch: async () => new Response(JSON.stringify({ transactions: [credit("0.0.666-1796900000-000000001", "1796900000.000000001", 5)] }), { status: 200 }) });
    expect(await ops.findFunding(ACCOUNT)).toBeNull();
  });
});
