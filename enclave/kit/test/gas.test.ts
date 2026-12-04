import { describe, expect, it } from "vitest";
import { estimateGasLimit, gasWithMargin, MAX_GAS_LIMIT, MIN_GAS_LIMIT } from "../src/gas.ts";

describe("gas limits through a Hedera relay (its estimate runs on the mirror node's lagging state)", () => {
  it("twice the estimate, at least 100 000, at most 14 M", () => {
    // the local rehearsal's measure: the same call estimated 38 287 right after another one, 73 461 used
    expect(gasWithMargin(38_287n)).toBe(100_000n);
    expect(gasWithMargin(80_749n)).toBe(161_498n);
    expect(gasWithMargin(73_461n)).toBeGreaterThan(73_461n);
    expect(gasWithMargin(9_000_000n)).toBe(MAX_GAS_LIMIT);
    expect(gasWithMargin(0n)).toBe(MIN_GAS_LIMIT);
  });

  it("asks the relay's estimate for the exact call and account, then adds the margin", async () => {
    const seen: unknown[] = [];
    const client = { estimateContractGas: async (request: never) => (seen.push(request), 320_000n) };
    const request = { address: "0x00000000000000000000000000000000006b1a01" as const, abi: [], functionName: "answerValidation", args: ["0x01", "inference"], account: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" as const };
    expect(await estimateGasLimit(client, request)).toBe(640_000n);
    expect(seen).toEqual([request]);
  });
});
