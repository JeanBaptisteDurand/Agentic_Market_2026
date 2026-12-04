import { describe, expect, it } from "vitest";
import {
  AddressSchema,
  BaseUnitsSchema,
  Bytes32Schema,
  EntityIdSchema,
  HashscanUrlSchema,
  HbarDecimalSchema,
  IsoDateTimeSchema,
  LowercaseAddressSchema,
  MachineRoleSchema,
  PaidRoleSchema,
  PublicMachineUrlSchema,
  SignatureSchema,
  TransactionIdSchema,
  TxRefSchema,
  UsdcDecimalSchema,
  UsdPriceSchema,
  publicMachineUrl,
} from "../../src/contracts/primitives.ts";

const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) => schema.safeParse(value).success;

describe("primitives", () => {
  it("entity ids", () => {
    expect(ok(EntityIdSchema, "0.0.429274")).toBe(true);
    expect(ok(EntityIdSchema, "0.0.429274-abcde")).toBe(false);
    expect(ok(EntityIdSchema, 429274)).toBe(false);
  });

  it("addresses: any case with a valid checksum, or lowercase where hashed", () => {
    expect(ok(AddressSchema, "0x8004A818BFB912233c491871b3d84c89A494BD9e")).toBe(true);
    expect(ok(AddressSchema, "0x8004a818bfb912233c491871b3d84c89a494bd9e")).toBe(true);
    expect(ok(AddressSchema, "0x8004A818bfb912233c491871b3d84c89a494bd9e")).toBe(false);
    expect(ok(LowercaseAddressSchema, "0x8004a818bfb912233c491871b3d84c89a494bd9e")).toBe(true);
    expect(ok(LowercaseAddressSchema, "0x8004A818BFB912233c491871b3d84c89A494BD9e")).toBe(false);
  });

  it("bytes32, signatures and base units", () => {
    expect(ok(Bytes32Schema, `0x${"a".repeat(64)}`)).toBe(true);
    expect(ok(Bytes32Schema, `0x${"A".repeat(64)}`)).toBe(false);
    expect(ok(SignatureSchema, `0x${"1".repeat(128)}1b`)).toBe(true);
    expect(ok(SignatureSchema, `0x${"1".repeat(128)}`)).toBe(false);
    expect(ok(BaseUnitsSchema, "150000")).toBe(true);
    expect(ok(BaseUnitsSchema, "0.15")).toBe(false);
    expect(ok(BaseUnitsSchema, 150000)).toBe(false);
  });

  it("decimal amounts typed by a person", () => {
    expect(ok(UsdcDecimalSchema, "0.50")).toBe(true);
    expect(ok(UsdcDecimalSchema, "0.0000001")).toBe(false);
    expect(ok(HbarDecimalSchema, "0.00000001")).toBe(true);
    expect(ok(HbarDecimalSchema, "1e3")).toBe(false);
  });

  it("dates, transaction ids and links", () => {
    expect(ok(IsoDateTimeSchema, "2026-12-04T10:00:00Z")).toBe(true);
    expect(ok(IsoDateTimeSchema, "2026-12-04T10:00:00.123Z")).toBe(true);
    expect(ok(IsoDateTimeSchema, "2026-12-04T11:00:00+01:00")).toBe(false);
    expect(ok(TransactionIdSchema, "0.0.88-1640084590-665216882")).toBe(true);
    expect(ok(TransactionIdSchema, "0.0.88@1640084590.665216882")).toBe(false);
    expect(ok(HashscanUrlSchema, "https://hashscan.io/testnet/account/0.0.5")).toBe(true);
    expect(ok(HashscanUrlSchema, "https://hashscan.io/testnet/transaction/0.0.88@1640084590.665216882")).toBe(false);
    expect(
      ok(TxRefSchema, {
        txId: "0.0.88-1640084590-665216882",
        url: "https://hashscan.io/testnet/transaction/0.0.88-1640084590-665216882",
      }),
    ).toBe(true);
  });

  it("machine roles and paid roles", () => {
    for (const role of ["inference", "fleet-host", "verifier", "data-seller", "skill:video-cut"]) expect(ok(MachineRoleSchema, role), role).toBe(true);
    for (const role of ["skill:", "skill:Video", "admin", "skill:video cut"]) expect(ok(MachineRoleSchema, role), role).toBe(false);
    expect(ok(PaidRoleSchema, "skill:subtitle-burn")).toBe(true);
    expect(ok(PaidRoleSchema, "fleet-host")).toBe(false);
    expect(ok(PaidRoleSchema, "data-seller")).toBe(true);
  });

  it("a machine's public URL: https with a host name, no user, query, fragment or @, no trailing slash", () => {
    expect(publicMachineUrl("https://seller.machines.example.org")).toBe("https://seller.machines.example.org");
    expect(publicMachineUrl("https://Seller.Example.org/")).toBe("https://seller.example.org");
    expect(publicMachineUrl("https://abc-8080.dstack-prod5.phala.network/data/")).toBe("https://abc-8080.dstack-prod5.phala.network/data");
    expect(publicMachineUrl("https://seller.example.org:8443")).toBe("https://seller.example.org:8443");
    for (const bad of [
      "http://seller.example.org",
      "https://user@seller.example.org",
      "https://user:pw@seller.example.org",
      "https://seller.example.org/@x",
      "https://seller.example.org?key=1",
      "https://seller.example.org/#x",
      "https://seller.example.org/a b",
      "https://127.0.0.1",
      "https://localhost",
      "https://seller.localhost",
      "https://Seller.LOCALHOST",
      "https://printer.local",
      "https://a.internal",
      "https://seller.invalid",
      "https://seller.test",
      "https://seller.example",
      "https://nas.home.arpa",
      "https://[::1]",
      "javascript:alert(1)",
      "https://seller.example.org/%2e%2e/x",
      `https://seller.example.org/${"a".repeat(200)}`,
      "",
      42,
      null,
    ]) {
      expect(publicMachineUrl(bad), String(bad)).toBe(null);
    }
    expect(ok(PublicMachineUrlSchema, "https://seller.example.org")).toBe(true);
    expect(ok(PublicMachineUrlSchema, "https://seller.localhost")).toBe(false);
    expect(ok(PublicMachineUrlSchema, "https://a.internal")).toBe(false);
    // A special-use word inside a public name is fine.
    expect(publicMachineUrl("https://localhost.example.org")).toBe("https://localhost.example.org");
    expect(publicMachineUrl("https://internal-tools.example.org")).toBe("https://internal-tools.example.org");
    // The schema takes the normalized text only.
    expect(ok(PublicMachineUrlSchema, "https://seller.example.org/")).toBe(false);
    expect(ok(PublicMachineUrlSchema, "https://Seller.example.org")).toBe(false);
  });

  it("USD prices as the fleet host formats them", () => {
    expect(ok(UsdPriceSchema, "0.05036552")).toBe(true);
    expect(ok(UsdPriceSchema, "12")).toBe(true);
    for (const bad of ["-0.05", "0.05 USD", "1e-2", ".5", "", 0.05]) expect(ok(UsdPriceSchema, bad), String(bad)).toBe(false);
  });
});
