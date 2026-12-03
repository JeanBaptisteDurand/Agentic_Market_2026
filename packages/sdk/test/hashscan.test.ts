import { describe, expect, it } from "vitest";
import {
  hashscanAccountUrl,
  hashscanContractUrl,
  hashscanTokenUrl,
  hashscanTopicUrl,
  hashscanTransactionUrl,
  isHashscanUrl,
} from "../src/hashscan.ts";
import { HederaIdError } from "../src/ids.ts";

describe("HashScan links", () => {
  it("writes a transaction link with the dash form, never with @", () => {
    const url = hashscanTransactionUrl("0.0.88@1640084590.665216882");
    expect(url).toBe("https://hashscan.io/testnet/transaction/0.0.88-1640084590-665216882");
    expect(url).not.toContain("@");
    expect(hashscanTransactionUrl("0.0.88-1640084590-665216882")).toBe(url);
  });

  it("accepts a consensus timestamp as the transaction reference", () => {
    expect(hashscanTransactionUrl("1640084590.665216882")).toBe(
      "https://hashscan.io/testnet/transaction/1640084590.665216882",
    );
  });

  it("writes account, topic, token and contract links", () => {
    expect(hashscanAccountUrl("0.0.1234")).toBe("https://hashscan.io/testnet/account/0.0.1234");
    expect(hashscanTopicUrl("0.0.77")).toBe("https://hashscan.io/testnet/topic/0.0.77");
    expect(hashscanTokenUrl("0.0.429274")).toBe("https://hashscan.io/testnet/token/0.0.429274");
    expect(hashscanContractUrl("0.0.1414040")).toBe("https://hashscan.io/testnet/contract/0.0.1414040");
    expect(hashscanContractUrl("0x0000000000000000000000000000000000159398")).toBe(
      "https://hashscan.io/testnet/contract/0.0.1414040",
    );
  });

  it("refuses what it cannot link without @", () => {
    expect(() => hashscanTransactionUrl("0.0.88@1640084590")).toThrow(HederaIdError);
    expect(() => hashscanAccountUrl("0.0.12-abcde")).toThrow(HederaIdError);
    expect(() => hashscanContractUrl("0x8004a818bfb912233c491871b3d84c89a494bd9e")).toThrow(/resolve/);
  });

  it("recognizes only the five allowed link forms", () => {
    expect(isHashscanUrl("https://hashscan.io/testnet/transaction/0.0.88-1640084590-665216882")).toBe(true);
    expect(isHashscanUrl("https://hashscan.io/testnet/transaction/1640084590.665216882")).toBe(true);
    expect(isHashscanUrl("https://hashscan.io/testnet/topic/0.0.5")).toBe(true);
    expect(isHashscanUrl("https://hashscan.io/testnet/transaction/0.0.88@1640084590.665216882")).toBe(false);
    expect(isHashscanUrl("https://hashscan.io/mainnet/account/0.0.5")).toBe(false);
    expect(isHashscanUrl("http://hashscan.io/testnet/account/0.0.5")).toBe(false);
    expect(isHashscanUrl("https://evil.example/testnet/account/0.0.5")).toBe(false);
  });
});
