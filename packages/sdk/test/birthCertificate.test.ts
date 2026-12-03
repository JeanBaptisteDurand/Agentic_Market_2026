import { concat, encodeAbiParameters, keccak256, toBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import {
  BIRTH_CERTIFICATE_TYPE_STRING,
  birthCertificateHash,
  buildBirthCertificate,
  signBirthCertificate,
  templateHash,
  verifyBirthCertificate,
} from "../src/birthCertificate.ts";
import { BRAND } from "../src/brand.ts";
import type { BirthCertificate } from "../src/contracts/birthCertificate.ts";
import { EIP712_DOMAIN_TYPE } from "../src/eip712.ts";

const host = privateKeyToAccount(keccak256(toBytes("sdk test: fleet host key")));
const notHost = privateKeyToAccount(keccak256(toBytes("sdk test: not the fleet host")));

/** The example of docs/contracts/receipts.md (§ birth certificate). */
const example = (): BirthCertificate =>
  buildBirthCertificate({
    agent: "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
    owner: "0x5B38Da6a701c568545dCfcB03FcB875f56beddC4",
    templateId: "smart-dca-plus",
    rulesHash: "0x84dbe720533a2bbeb14259414747f32023ed52fa10201837d07c0e7729ad809c",
    vault: "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4",
    bornAt: 1796950800,
  });

/** As `AgentVault.certificateStructHash` and `Eip712.hashTypedData` do in Solidity. */
function digestByHand(c: BirthCertificate): Hex {
  const structHash = keccak256(
    encodeAbiParameters(
      [
        { type: "bytes32" },
        { type: "address" },
        { type: "address" },
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "address" },
        { type: "uint64" },
      ],
      [
        keccak256(toBytes(BIRTH_CERTIFICATE_TYPE_STRING)),
        c.agent as Hex,
        c.owner as Hex,
        c.templateHash as Hex,
        c.rulesHash as Hex,
        c.vault as Hex,
        BigInt(c.bornAt),
      ],
    ),
  );
  const domainSeparator = keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }],
      [keccak256(toBytes(EIP712_DOMAIN_TYPE)), keccak256(toBytes(BRAND.name)), keccak256(toBytes("1")), 296n],
    ),
  );
  return keccak256(concat(["0x1901", domainSeparator, structHash]));
}

describe("birth certificate", () => {
  it("hashes the template id", () => {
    expect(templateHash("smart-dca-plus")).toBe(keccak256(toBytes("smart-dca-plus")));
    expect(() => templateHash("Smart DCA+")).toThrow();
  });

  it("uses the type string of AgentVault", () => {
    expect(BIRTH_CERTIFICATE_TYPE_STRING).toBe(
      "BirthCertificate(address agent,address owner,bytes32 templateHash,bytes32 rulesHash,address vault,uint64 bornAt)",
    );
  });

  it("has the documented EIP-712 digest (it changes with BRAND.name)", () => {
    const c = example();
    expect(birthCertificateHash(c)).toBe(digestByHand(c));
    expect(birthCertificateHash(c)).toBe("0x5e3f489620e060711ebbbbb0dd8e35ce266dac1fd7cf8b8bfc05e8e6dc59787b");
  });

  it("is signed by the host and verified with the expected host, vault and rules (I6)", async () => {
    const signed = await signBirthCertificate(example(), host);
    expect(
      await verifyBirthCertificate(signed, {
        expectedHost: host.address,
        expectedVault: "0x9A3E0F7C41D2B8E6A5C4B3D2E1F0A9B8C7D6E5F4".replace("0X", "0x"),
        expectedRulesHash: "0x84dbe720533a2bbeb14259414747f32023ed52fa10201837d07c0e7729ad809c",
      }),
    ).toMatchObject({ ok: true, host: host.address.toLowerCase() });
  });

  it("refuses an agent not born from the admitted host", async () => {
    const signed = await signBirthCertificate(example(), notHost);
    expect(await verifyBirthCertificate(signed, { expectedHost: host.address })).toEqual({
      ok: false,
      reason: "the certificate is not signed by the expected fleet host",
    });
  });

  it("refuses the certificate of another vault", async () => {
    const signed = await signBirthCertificate(example(), host);
    expect(await verifyBirthCertificate(signed, { expectedVault: "0x0000000000000000000000000000000000000001" })).toEqual({
      ok: false,
      reason: "the certificate names another vault",
    });
  });

  it("refuses a certificate changed after signing", async () => {
    const signed = await signBirthCertificate(example(), host);
    const changed = { ...signed, certificate: { ...signed.certificate, vault: "0x0000000000000000000000000000000000000001" } };
    expect((await verifyBirthCertificate(changed)).ok).toBe(false);
  });

  it("refuses a malformed certificate", async () => {
    expect((await verifyBirthCertificate({ certificate: {}, host: "0x", signature: "0x" })).ok).toBe(false);
  });
});
