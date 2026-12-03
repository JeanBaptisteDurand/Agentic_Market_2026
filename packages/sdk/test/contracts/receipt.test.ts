import { describe, expect, it } from "vitest";
import { PaymentRefSchema, ReceiptSchema } from "../../src/contracts/receipt.ts";

const receipt = {
  version: 1,
  role: "skill:video-cut",
  serviceVersion: "1.0.0",
  payer: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4",
  amount: "50000",
  paymentRef: "0.0.6514537-1796900000-123456789",
  requestHash: "0xa3bb0f1f79e786d6178675876ef2436fcf15320abe6139c289befdb5cd5aeef3",
  responseHash: "0xc13f8fa911574eb7721c9784f96b4f26916a72ea8b6fe8aeed66696b2de150c9",
  gpuAttestationHash: `0x${"00".repeat(32)}`,
  timestamp: 1796900000,
  nonce: `0x${"ab".repeat(32)}`,
};

describe("receipt schema", () => {
  it("accepts the documented example", () => {
    expect(ReceiptSchema.safeParse(receipt).success).toBe(true);
  });

  it("takes a settlement transaction or a credit id as the payment reference", () => {
    expect(PaymentRefSchema.safeParse("0.0.6514537-1796900000-123456789").success).toBe(true);
    expect(PaymentRefSchema.safeParse("credit:7f3a9c21d4").success).toBe(true);
    expect(PaymentRefSchema.safeParse("0.0.6514537@1796900000.123456789").success).toBe(false);
    expect(PaymentRefSchema.safeParse("credit:no spaces").success).toBe(false);
  });

  it("refuses a fleet-host or verifier role (they do not sell calls), and extra fields", () => {
    expect(ReceiptSchema.safeParse({ ...receipt, role: "fleet-host" }).success).toBe(false);
    expect(ReceiptSchema.safeParse({ ...receipt, role: "verifier" }).success).toBe(false);
    expect(ReceiptSchema.safeParse({ ...receipt, note: "x" }).success).toBe(false);
  });

  it("refuses a checksummed payer and a numeric amount", () => {
    expect(ReceiptSchema.safeParse({ ...receipt, payer: "0x5B38Da6a701c568545dCfcB03FcB875f56beddC4" }).success).toBe(false);
    expect(ReceiptSchema.safeParse({ ...receipt, amount: 50000 }).success).toBe(false);
  });
});
