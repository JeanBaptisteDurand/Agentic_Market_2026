import { concat, encodeAbiParameters, keccak256, toBytes, toHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { BRAND } from "../src/brand.ts";
import { EIP712_DOMAIN_TYPE } from "../src/eip712.ts";
import {
  RECEIPT_TYPE_STRING,
  ZERO_BYTES32,
  buildReceipt,
  hashBody,
  receiptHash,
  signReceipt,
  signedReceiptFromJson,
  signedReceiptToJson,
  verifyReceipt,
} from "../src/receipts.ts";
import type { Receipt, SignedReceipt } from "../src/contracts/receipt.ts";

// Test keys are derived at run time from a label: no key is written in the repository.
const machine = privateKeyToAccount(keccak256(toBytes("sdk test: machine key")));
const otherMachine = privateKeyToAccount(keccak256(toBytes("sdk test: another machine key")));

/** The example of docs/contracts/receipts.md. */
function exampleReceipt(): Receipt {
  return buildReceipt({
    role: "skill:video-cut",
    skillVersion: "1.0.0",
    payer: "0x5B38Da6a701c568545dCfcB03FcB875f56beddC4",
    amount: 50_000n,
    payment: "0.0.6514537-1796900000-123456789",
    requestHash: hashBody("example request body"),
    responseHash: hashBody("example response body"),
    timestamp: 1796900000,
    nonce: `0x${"ab".repeat(32)}`,
  });
}

/** The digest computed by hand, as `ReceiptVotes.receiptStructHash` and `Eip712.hashTypedData` do in Solidity. */
function digestByHand(r: Receipt): Hex {
  const typeHash = keccak256(toBytes(RECEIPT_TYPE_STRING));
  const structHash = keccak256(
    encodeAbiParameters(
      [
        { type: "bytes32" },
        { type: "uint16" },
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "address" },
        { type: "uint256" },
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "uint64" },
        { type: "bytes32" },
      ],
      [
        typeHash,
        r.version,
        keccak256(toBytes(r.role)),
        keccak256(toBytes(r.skillVersion)),
        r.payer as Hex,
        BigInt(r.amount),
        keccak256(toBytes(r.payment)),
        r.requestHash as Hex,
        r.responseHash as Hex,
        r.gpuCheckHash as Hex,
        BigInt(r.timestamp),
        r.nonce as Hex,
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

describe("building a receipt", () => {
  it("normalizes case and fills defaults (an inference receipt has an empty skill version)", () => {
    const r = buildReceipt(
      {
        role: "inference",
        payer: "0x5B38Da6a701c568545dCfcB03FcB875f56beddC4",
        amount: "15000",
        payment: "credit:9f2c1d7e",
        requestHash: hashBody("a"),
        responseHash: hashBody("b"),
        gpuCheckHash: `0x${"12".repeat(32)}`,
      },
      { now: () => 1_796_900_000_123, randomBytes: (n) => new Uint8Array(n).fill(7) },
    );
    expect(r.payer).toBe("0x5b38da6a701c568545dcfcb03fcb875f56beddc4");
    expect(r.skillVersion).toBe("");
    expect(r.timestamp).toBe(1796900000);
    expect(r.nonce).toBe(toHex(new Uint8Array(32).fill(7)));
    expect(r.version).toBe(1);
    expect(buildReceipt({ ...exampleReceipt(), gpuCheckHash: undefined }).gpuCheckHash).toBe(ZERO_BYTES32);
  });

  it("writes the payment transaction in the dash form", () => {
    expect(buildReceipt({ ...exampleReceipt(), payment: "0.0.6514537@1796900000.123456789" }).payment).toBe(
      "0.0.6514537-1796900000-123456789",
    );
  });

  it("refuses a bad role, amount, payment or skill version", () => {
    const base = exampleReceipt();
    expect(() => buildReceipt({ ...base, role: "fleet-host" })).toThrow();
    expect(() => buildReceipt({ ...base, amount: "0.05" })).toThrow();
    expect(() => buildReceipt({ ...base, amount: "0" })).toThrow();
    expect(() => buildReceipt({ ...base, payment: "credit:short" })).toThrow();
    expect(() => buildReceipt({ ...base, skillVersion: "" })).toThrow();
    expect(() => buildReceipt({ ...base, role: "inference" })).toThrow();
    // the data seller (spec S6 § 2 ter) is a paid role that is not a skill: no skill version
    expect(() => buildReceipt({ ...base, role: "data-seller" })).toThrow();
    expect(buildReceipt({ ...base, role: "data-seller", skillVersion: "" }).role).toBe("data-seller");
  });

  it("hashes bodies with sha256", () => {
    expect(hashBody("abc")).toBe("0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(hashBody(new TextEncoder().encode("abc"))).toBe(hashBody("abc"));
  });
});

describe("receipt hash (EIP-712 digest)", () => {
  it("equals the documented formula computed by hand", () => {
    const r = exampleReceipt();
    expect(receiptHash(r)).toBe(digestByHand(r));
  });

  it("uses the type string of ReceiptVotes", () => {
    expect(RECEIPT_TYPE_STRING).toBe(
      "Receipt(uint16 version,string role,string skillVersion,address payer,uint256 amount,string payment,bytes32 requestHash,bytes32 responseHash,bytes32 gpuCheckHash,uint64 timestamp,bytes32 nonce)",
    );
  });

  it("matches the value printed in docs/contracts/receipts.md (it changes with BRAND.name)", () => {
    expect(BRAND.name).toBe("sealcell");
    expect(receiptHash(exampleReceipt())).toBe("0xe5fe4076fb77bbaff17a12824dd54f64a73659e3801d457506fa2f1c6313bf67");
  });

  it("changes when any field changes", () => {
    const r = exampleReceipt();
    const h = receiptHash(r);
    expect(receiptHash({ ...r, amount: "50001" })).not.toBe(h);
    expect(receiptHash({ ...r, role: "skill:video-cuts" })).not.toBe(h);
    expect(receiptHash({ ...r, skillVersion: "1.0.1" })).not.toBe(h);
    expect(receiptHash({ ...r, timestamp: r.timestamp + 1 })).not.toBe(h);
  });
});

describe("signing and verifying", () => {
  it("signs with a machine key and verifies", async () => {
    const signed = await signReceipt(exampleReceipt(), machine);
    expect(signed.signer).toBe(machine.address.toLowerCase());
    const result = await verifyReceipt(signed, { expectedSigner: machine.address });
    expect(result).toMatchObject({ ok: true, receiptHash: receiptHash(exampleReceipt()) });
  });

  it("refuses a receipt changed after signing", async () => {
    const signed = await signReceipt(exampleReceipt(), machine);
    const tampered: SignedReceipt = { ...signed, receipt: { ...signed.receipt, amount: "5000000" } };
    expect(await verifyReceipt(tampered)).toEqual({ ok: false, reason: "the signature was not made by the stated signer" });
  });

  it("refuses a receipt signed by another key than the expected one", async () => {
    const signed = await signReceipt(exampleReceipt(), otherMachine);
    expect((await verifyReceipt(signed)).ok).toBe(true);
    expect(await verifyReceipt(signed, { expectedSigner: machine.address })).toEqual({
      ok: false,
      reason: "the receipt is not signed by the expected machine key",
    });
  });

  it("refuses a signer field that lies", async () => {
    const signed = await signReceipt(exampleReceipt(), otherMachine);
    expect((await verifyReceipt({ ...signed, signer: machine.address.toLowerCase() })).ok).toBe(false);
  });

  it("refuses the malleable twin (high s) and a v of 0 or 1, as OpenZeppelin's ECDSA does", async () => {
    const signed = await signReceipt(exampleReceipt(), machine);
    const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
    const r = signed.signature.slice(2, 66);
    const s = BigInt(`0x${signed.signature.slice(66, 130)}`);
    const v = Number.parseInt(signed.signature.slice(130), 16);
    const twin = `0x${r}${(n - s).toString(16).padStart(64, "0")}${(v === 27 ? 28 : 27).toString(16)}`;
    expect((await verifyReceipt({ ...signed, signature: twin })).ok).toBe(false);
    const vZero = `${signed.signature.slice(0, 130)}00`;
    expect(await verifyReceipt({ ...signed, signature: vZero })).toEqual({ ok: false, reason: "the signature's v must be 27 or 28" });
  });

  it("refuses a malformed object", async () => {
    expect((await verifyReceipt({})).ok).toBe(false);
    expect((await verifyReceipt(null)).ok).toBe(false);
  });
});

describe("canonical JSON (receipts.jsonl)", () => {
  it("round-trips and sorts keys", async () => {
    const signed = await signReceipt(exampleReceipt(), machine);
    const line = signedReceiptToJson(signed);
    expect(line.startsWith('{"receipt":{"amount":"50000","gpuCheckHash":')).toBe(true);
    expect(line).not.toContain(" ");
    expect(signedReceiptFromJson(line)).toEqual(signed);
  });
});
