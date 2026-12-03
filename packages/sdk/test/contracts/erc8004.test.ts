import { describe, expect, it } from "vitest";
import { ERC8004_REGISTRATION_TYPE, Erc8004RegistrationSchema, testnetRegistration } from "../../src/contracts/erc8004.ts";

describe("ERC-8004 registration file", () => {
  const registration = {
    type: ERC8004_REGISTRATION_TYPE,
    name: "video-cut",
    description: "Cuts a short promo from video clips, in a sealed machine verified on Hedera.",
    image: "https://example.org/video-cut.png",
    services: [
      { name: "x402", endpoint: "https://example.org/skills/video-cut/run" },
      { name: "MCP", endpoint: "https://example.org/mcp", version: "2025-11-25" },
    ],
    x402Support: true,
    registrations: [testnetRegistration(212n)],
    supportedTrust: ["tee-attestation", "reputation"],
  };

  it("parses the example of ARCHITECTURE § 5.8", () => {
    expect(Erc8004RegistrationSchema.safeParse(registration).success).toBe(true);
    expect(registration.registrations[0]).toEqual({
      agentRegistry: "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e",
      agentId: "212",
    });
  });

  it("refuses another type and a malformed registry", () => {
    expect(Erc8004RegistrationSchema.safeParse({ ...registration, type: "registration-v2" }).success).toBe(false);
    expect(
      Erc8004RegistrationSchema.safeParse({ ...registration, registrations: [{ agentRegistry: "hedera:0.0.1", agentId: 1 }] }).success,
    ).toBe(false);
  });
});
