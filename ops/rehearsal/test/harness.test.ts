/**
 * The rehearsal harness, offline: it refuses to run outside the guarded local mode, its external
 * block fits the shared deployments schema, and its results never carry a local development key.
 */
import { DeploymentsSchema } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { requireLocalNetwork } from "../src/env.ts";
import { hideInResults } from "../src/results.ts";
import { externalBlock, type LocalStandIns } from "../src/setup.ts";
import { findSplitTransaction, type MirrorTransaction, type SplitExpectation } from "../src/skill.ts";

const standIns: LocalStandIns = {
  tokens: {
    usdc: { tokenId: "0.0.2150", address: "0x0000000000000000000000000000000000000866", decimals: 6 },
    saucerUsdc: { tokenId: "0.0.2151", address: "0x0000000000000000000000000000000000000867", decimals: 6 },
    whbar: { tokenId: "0.0.2152", address: "0x0000000000000000000000000000000000000868", decimals: 8 },
  },
  routerV2: { address: "0x23f5e49569a835d7bf9aefd30e4f60cdd570f225", contractId: "0.0.2153" },
  routerV1: { address: "0x8a7fa94487d0d0460550e5f3f80a663c39ac8b10", contractId: "0.0.2154" },
  quoterV2: { address: "0x8a7fa94487d0d0460550e5f3f80a663c39ac8b11", contractId: "0.0.2155" },
  chainlink: "0x8a7fa94487d0d0460550e5f3f80a663c39ac8b12",
  supra: "0x8a7fa94487d0d0460550e5f3f80a663c39ac8b13",
  identity: "0x3658accab6ab0fe6eede58c67812ab43b137cb41",
  validation: "0xb5d100d1be8c360665cd5e250a70df0e41f95466",
};

describe("rehearsal harness", () => {
  it("refuses to run outside the guarded local mode, before any request", async () => {
    await expect(requireLocalNetwork({})).rejects.toThrow(/guarded local mode/);
    await expect(requireLocalNetwork({ HEDERA_LOCAL_REHEARSAL: "1", HEDERA_JSON_RPC_URL: "https://testnet.hashio.io/api", MIRROR_NODE_URL: "http://127.0.0.1:5551" })).rejects.toThrow(/not on this machine/);
  });

  it("writes an external block that fits the shared deployments schema", () => {
    const doc = {
      network: "hedera-testnet",
      chainId: 296,
      updatedAt: "2026-12-04T05:00:00Z",
      contracts: {},
      external: externalBlock(standIns),
      topics: {},
    };
    const parsed = DeploymentsSchema.safeParse(doc);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
  });

  it("scrubs the tool's development keys from every recorded line (scrubText)", async () => {
    const { scrubText } = await import("../src/results.ts");
    const key = `0x${"ab".repeat(32)}`;
    hideInResults([key]);
    expect(scrubText(`failed with ${key.slice(2).toUpperCase()} and ${key}`)).toBe("failed with <local dev key> and 0x<local dev key>");
  });

  it("the split check passes only for ONE successful transaction paying the three exact parts out of the machine", () => {
    const expect8500: SplitExpectation = { token: "0.0.1030", machine: "0.0.1040", creator: "0.0.1016", operator: "0.0.1017", platform: "0.0.1012", parts: { creator: 8500n, operator: 1000n, platform: 500n } };
    const leg = (account: string, amount: number) => ({ account, amount, token_id: "0.0.1030" });
    const atomic: MirrorTransaction = { transaction_id: "0.0.1040-1796380000-000000001", result: "SUCCESS", token_transfers: [leg("0.0.1040", -10_000), leg("0.0.1016", 8500), leg("0.0.1017", 1000), leg("0.0.1012", 500)] };
    expect(findSplitTransaction([atomic], expect8500)?.transactionId).toBe("0.0.1040-1796380000-000000001");
    // three separate transfers: no single transaction pays everyone
    const separate: MirrorTransaction[] = [
      { transaction_id: "a", result: "SUCCESS", token_transfers: [leg("0.0.1040", -8500), leg("0.0.1016", 8500)] },
      { transaction_id: "b", result: "SUCCESS", token_transfers: [leg("0.0.1040", -1000), leg("0.0.1017", 1000)] },
      { transaction_id: "c", result: "SUCCESS", token_transfers: [leg("0.0.1040", -500), leg("0.0.1012", 500)] },
    ];
    expect(findSplitTransaction(separate, expect8500)).toBeNull();
    // a wrong amount, a failed transaction, another token, another payer
    expect(findSplitTransaction([{ ...atomic, token_transfers: [leg("0.0.1040", -10_000), leg("0.0.1016", 8000), leg("0.0.1017", 1500), leg("0.0.1012", 500)] }], expect8500)).toBeNull();
    expect(findSplitTransaction([{ ...atomic, result: "INSUFFICIENT_TOKEN_BALANCE" }], expect8500)).toBeNull();
    expect(findSplitTransaction([{ ...atomic, token_transfers: atomic.token_transfers!.map((x) => ({ ...x, token_id: "0.0.9" })) }], expect8500)).toBeNull();
    expect(findSplitTransaction([{ ...atomic, token_transfers: [leg("0.0.1099", -10_000), ...atomic.token_transfers!.slice(1)] }], expect8500)).toBeNull();
  });
});
