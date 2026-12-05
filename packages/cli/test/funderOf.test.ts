/**
 * `init` completes a hollow account by paying 1 tinybar to the account that funded it, found on the
 * mirror node. Testnet's mirror node answers an unbounded `order=asc` query with an empty page and a
 * link to the next one (measured December 5, 2026): the look-up starts at the account's creation.
 */
import { describe, expect, it } from "vitest";
import { funderOf } from "../src/init/funding.ts";

const ACCOUNT = "0.0.7400001";
const FUNDER = "0.0.7400000";
const CREATED = "1796900100.000000002";

/** A mirror node that behaves like testnet's: nothing for an unbounded ascending query. */
function testnetMirror(options: { created: unknown } = { created: CREATED }) {
  const paths: string[] = [];
  const getJson = async (path: string): Promise<unknown | null> => {
    paths.push(path);
    if (path.startsWith(`/api/v1/accounts/${ACCOUNT}`)) return options.created === undefined ? null : { account: ACCOUNT, created_timestamp: options.created };
    if (path.includes(`timestamp=gte:${CREATED}`)) return { transactions: [{ transaction_id: `${FUNDER}-1796900099-000000001` }], links: { next: null } };
    return { transactions: [], links: { next: `/api/v1/transactions?account.id=${ACCOUNT}&order=asc&limit=1&timestamp=gt:1711996520.644859296` } };
  };
  return { getJson, paths };
}

describe("funderOf", () => {
  it("finds the funder from the account's creation on, where an unbounded query finds nothing", async () => {
    const m = testnetMirror();
    expect(await funderOf(m.getJson, ACCOUNT)).toBe(FUNDER);
    expect(m.paths.some((p) => p.includes(`&timestamp=gte:${CREATED}`))).toBe(true);
  });

  it("without a creation time it asks as before, and an empty page means no funder yet", async () => {
    const m = testnetMirror({ created: undefined });
    expect(await funderOf(m.getJson, ACCOUNT)).toBeNull();
    expect(m.paths.at(-1)).toBe(`/api/v1/transactions?account.id=${ACCOUNT}&order=asc&limit=1`);
  });

  it("ignores a creation time that is not a consensus timestamp", async () => {
    const m = testnetMirror({ created: "1796900100&order=desc" });
    expect(await funderOf(m.getJson, ACCOUNT)).toBeNull();
    expect(m.paths.every((p) => !p.includes("order=desc"))).toBe(true);
  });

  it("never names the account itself as its funder", async () => {
    const getJson = async (path: string) =>
      path.startsWith("/api/v1/accounts/") ? { created_timestamp: CREATED } : { transactions: [{ transaction_id: `${ACCOUNT}-1796900099-000000001` }] };
    expect(await funderOf(getJson, ACCOUNT)).toBeNull();
  });
});
