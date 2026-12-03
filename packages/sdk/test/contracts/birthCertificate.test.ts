import { describe, expect, it } from "vitest";
import { BirthCertificateSchema, SignedBirthCertificateSchema } from "../../src/contracts/birthCertificate.ts";

const certificate = {
  agent: "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
  owner: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4",
  templateHash: "0x7dd3360272eaab6b4b9147e1a35108969131c22e75c9f0985282d77f1031f6ec",
  rulesHash: "0x84dbe720533a2bbeb14259414747f32023ed52fa10201837d07c0e7729ad809c",
  vault: "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4",
  bornAt: 1796950800,
};

describe("birth certificate schema", () => {
  it("accepts the documented example", () => {
    expect(BirthCertificateSchema.safeParse(certificate).success).toBe(true);
  });

  it("refuses checksummed addresses (hashed JSON is lowercase), a missing vault and extra fields", () => {
    expect(BirthCertificateSchema.safeParse({ ...certificate, owner: "0x5B38Da6a701c568545dCfcB03FcB875f56beddC4" }).success).toBe(false);
    const { vault: _vault, ...noVault } = certificate;
    expect(BirthCertificateSchema.safeParse(noVault).success).toBe(false);
    expect(BirthCertificateSchema.safeParse({ ...certificate, name: "dca-1" }).success).toBe(false);
    expect(BirthCertificateSchema.safeParse({ ...certificate, version: 1 }).success).toBe(false);
  });

  it("needs the host and a 65-byte signature when signed", () => {
    const signature = `0x${"11".repeat(64)}1b`;
    expect(SignedBirthCertificateSchema.safeParse({ certificate, host: certificate.owner, signature }).success).toBe(true);
    expect(SignedBirthCertificateSchema.safeParse({ certificate, signature }).success).toBe(false);
  });
});
