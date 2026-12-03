import { describe, expect, it } from "vitest";
import { BRIDGE_STATUS_PATH, BridgeStatusSchema } from "../../src/contracts/bridgeStatus.ts";

const status = {
  version: 1,
  updatedAt: "2026-12-05T08:21:30Z",
  leaks: { sentInClearToUnverifiedBytes: 0, sentEncryptedToVerifiedBytes: 1_843_200, requests: 24 },
  spend: { day: "2026-12-05", spentToday: "0.15", dailyCap: "1", perCallCap: "0.20" },
  machines: { verified: 2, gateway: { account: "0.0.7019010", admitted: true, expiresAt: "2026-12-12T09:00:00Z" } },
};

describe("the bridge's local status JSON", () => {
  it("parses the example", () => {
    expect(BridgeStatusSchema.safeParse(status).success).toBe(true);
    expect(BRIDGE_STATUS_PATH).toBe("/local/status");
  });

  it("refuses negative or fractional byte counts and a bad day", () => {
    expect(BridgeStatusSchema.safeParse({ ...status, leaks: { ...status.leaks, sentInClearToUnverifiedBytes: -1 } }).success).toBe(false);
    expect(BridgeStatusSchema.safeParse({ ...status, leaks: { ...status.leaks, requests: 1.5 } }).success).toBe(false);
    expect(BridgeStatusSchema.safeParse({ ...status, spend: { ...status.spend, day: "05/12/2026" } }).success).toBe(false);
    expect(BridgeStatusSchema.safeParse({ ...status, spend: { ...status.spend, spentToday: 0.15 } }).success).toBe(false);
  });
});
