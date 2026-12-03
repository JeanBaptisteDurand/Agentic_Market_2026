import { describe, expect, it } from "vitest";
import {
  HederaIdError,
  compareConsensusTimestamps,
  consensusTimestampToIso,
  consensusTimestampToUnixSeconds,
  formatConsensusTimestamp,
  fromLongZeroAddress,
  isConsensusTimestamp,
  isDashTransactionId,
  isEntityId,
  isLongZeroAddress,
  isTransactionId,
  parseEntityId,
  parseTransactionId,
  toDashTransactionId,
  toLongZeroAddress,
  toSdkTransactionId,
} from "../src/ids.ts";

describe("entity ids", () => {
  it("parses shard.realm.num", () => {
    expect(parseEntityId("0.0.429274")).toEqual({ shard: 0n, realm: 0n, num: 429274n });
  });

  it("refuses checksums, leading zeros, spaces and junk", () => {
    for (const bad of ["0.0.123-abcde", "0.0.0123", " 0.0.1", "0.0", "0.0.1.2", "a.b.c", "", "0.0.-1"]) {
      expect(isEntityId(bad), bad).toBe(false);
      expect(() => parseEntityId(bad)).toThrow(HederaIdError);
    }
  });

  it("refuses out-of-range parts", () => {
    expect(isEntityId(`0.0.${(1n << 64n).toString()}`)).toBe(false);
    expect(isEntityId(`${(1n << 32n).toString()}.0.1`)).toBe(false);
    expect(isEntityId(`0.0.${((1n << 64n) - 1n).toString()}`)).toBe(true);
  });
});

describe("long-zero addresses", () => {
  // The pairs of COMMON.md and spec S6: token ids and contract ids with their EVM address.
  const pairs: Array<[string, string]> = [
    ["0.0.429274", "0x0000000000000000000000000000000000068cda"], // Circle USDC
    ["0.0.5449", "0x0000000000000000000000000000000000001549"], // SaucerSwap test USDC
    ["0.0.1414040", "0x0000000000000000000000000000000000159398"], // SaucerSwap SwapRouter V2
    ["0.0.1390002", "0x00000000000000000000000000000000001535b2"], // SaucerSwap QuoterV2
    ["0.0.19264", "0x0000000000000000000000000000000000004b40"], // SaucerSwap RouterV3 (V1)
    ["0.0.0", "0x0000000000000000000000000000000000000000"],
  ];

  it("converts 0.0.n to 0x + n in hex, padded to 40 digits", () => {
    for (const [id, address] of pairs) expect(toLongZeroAddress(id), id).toBe(address);
  });

  it("converts a long-zero address back to 0.0.n, whatever its case", () => {
    for (const [id, address] of pairs) expect(fromLongZeroAddress(address.toUpperCase().replace("0X", "0x"))).toBe(id);
  });

  it("encodes shard and realm in the first 12 bytes", () => {
    expect(toLongZeroAddress("1.2.3")).toBe("0x0000000100000000000000020000000000000003");
  });

  it("returns null for a non-long-zero address (an ECDSA alias or a CREATE2 address)", () => {
    const other = "0x8004a818bfb912233c491871b3d84c89a494bd9e";
    expect(isLongZeroAddress(other)).toBe(false);
    expect(fromLongZeroAddress(other)).toBeNull();
  });

  it("throws on a malformed address", () => {
    expect(() => fromLongZeroAddress("0x1234")).toThrow(HederaIdError);
  });
});

describe("transaction ids", () => {
  it("converts the SDK form to the dash form and back", () => {
    expect(toDashTransactionId("0.0.88@1640084590.665216882")).toBe("0.0.88-1640084590-665216882");
    expect(toSdkTransactionId("0.0.88-1640084590-665216882")).toBe("0.0.88@1640084590.665216882");
  });

  it("keeps the 9 digits of nanoseconds", () => {
    expect(toDashTransactionId("0.0.5-1700000000-000000042")).toBe("0.0.5-1700000000-000000042");
    expect(parseTransactionId("0.0.5@1700000000.000000042")).toEqual({
      accountId: "0.0.5",
      seconds: 1700000000n,
      nanos: 42,
    });
  });

  it("refuses ambiguous or malformed ids", () => {
    for (const bad of ["0.0.5@1700000000.42", "0.0.5-1700000000", "0.0.5@1700000000", "0.0.05-1-000000001", "x"]) {
      expect(isTransactionId(bad), bad).toBe(false);
    }
  });

  it("tells the canonical dash form apart", () => {
    expect(isDashTransactionId("0.0.88-1640084590-665216882")).toBe(true);
    expect(isDashTransactionId("0.0.88@1640084590.665216882")).toBe(false);
  });
});

describe("consensus timestamps", () => {
  it("parses, formats and compares exactly", () => {
    expect(isConsensusTimestamp("1640084590.665216882")).toBe(true);
    expect(isConsensusTimestamp("1640084590.66")).toBe(false);
    expect(formatConsensusTimestamp(1640084590n, 5)).toBe("1640084590.000000005");
    expect(compareConsensusTimestamps("1.000000002", "1.000000010")).toBe(-1);
    expect(compareConsensusTimestamps("2.000000000", "1.999999999")).toBe(1);
    expect(compareConsensusTimestamps("2.000000000", "2.000000000")).toBe(0);
  });

  it("converts to unix seconds and ISO", () => {
    expect(consensusTimestampToUnixSeconds("1640084590.665216882")).toBe(1640084590);
    expect(consensusTimestampToIso("1640084590.665216882")).toBe("2021-12-21T11:03:10.665Z");
  });

  it("refuses nanos out of range", () => {
    expect(() => formatConsensusTimestamp(1, 1_000_000_000)).toThrow(HederaIdError);
  });
});
