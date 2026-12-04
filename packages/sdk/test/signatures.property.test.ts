/**
 * Property tests of the two EIP-712 structures our machines sign: receipts (the gateway, skills,
 * the data seller; I9, I10) and birth certificates (the fleet host; I6). For random keys and
 * random valid fields: signing then verifying gives back the signer; any change of any field, of
 * the signature, or the malleable twin of the signature is refused; verifying never throws.
 */
import fc from "fast-check";
import { toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { birthCertificateHash, signBirthCertificate, verifyBirthCertificate } from "../src/birthCertificate.ts";
import type { BirthCertificate } from "../src/contracts/birthCertificate.ts";
import { ReceiptSchema, type Receipt } from "../src/contracts/receipt.ts";
import { receiptHash, signReceipt, signedReceiptFromJson, signedReceiptToJson, verifyReceipt } from "../src/receipts.ts";

const runs = (n: number) => Math.max(1, Math.round(n * Number(process.env.PROPERTY_SCALE ?? 1)));

const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const hex = (length: number) => fc.uint8Array({ minLength: length, maxLength: length }).map((b) => toHex(b));
/** A signing key from 32 random bytes (reduced into the curve's range, never zero). */
const signer = fc.bigInt({ min: 1n, max: SECP256K1_N - 1n }).map((k) => privateKeyToAccount(`0x${k.toString(16).padStart(64, "0")}`));
const address = hex(20);
const bytes32 = hex(32);
const unixSeconds = fc.oneof(fc.integer({ min: 0, max: 4_102_444_800 }), fc.constantFrom(0, Number.MAX_SAFE_INTEGER));
const skillId = fc.stringMatching(/^[a-z][a-z0-9]{0,8}(-[a-z0-9]{1,6}){0,2}$/);
const semver = fc.tuple(fc.nat(99), fc.nat(99), fc.nat(99)).map(([a, b, c]) => `${a}.${b}.${c}`);
/** A uint256 amount above zero (the largest included). */
const amount = fc.oneof(fc.bigInt({ min: 1n, max: 10n ** 9n }), fc.bigInt({ min: 1n, max: 2n ** 256n - 1n }), fc.constant(2n ** 256n - 1n)).map(String);
/** Any amount the base-units shape allows (up to 78 digits), 2^256 and above included: a change to one of them must be refused too. */
const anyAmount = fc.oneof(amount, fc.bigInt({ min: 2n ** 256n, max: 10n ** 78n - 1n }).map(String), fc.constant((2n ** 256n).toString()));
const payment = fc.oneof(
  fc.tuple(fc.nat(), fc.integer({ min: 1, max: 999_999_999_999 }), fc.nat(999_999_999)).map(([n, s, ns]) => `0.0.${n}-${s}-${String(ns).padStart(9, "0")}`),
  fc.stringMatching(/^(credit|session):[0-9A-Za-z_-]{8,64}$/),
);

const roleAndVersion = fc.oneof(
  fc.constantFrom("inference", "data-seller").map((role) => ({ role, skillVersion: "" })),
  fc.tuple(skillId, semver).map(([id, skillVersion]) => ({ role: `skill:${id}`, skillVersion })),
);

const receipt: fc.Arbitrary<Receipt> = fc
  .record({ rv: roleAndVersion, payer: address, amount, payment, requestHash: bytes32, responseHash: bytes32, gpuCheckHash: bytes32, timestamp: unixSeconds, nonce: bytes32 })
  .map(({ rv, ...rest }) => ({ version: 1 as const, ...rv, ...rest }));

/** A field and another valid value for it (the change keeps the receipt valid, so only the signature can refuse it). */
const receiptChange = fc.oneof(
  fc.record({ field: fc.constant("roleAndVersion" as const), value: roleAndVersion }),
  fc.record({ field: fc.constantFrom("payer" as const), value: address }),
  fc.record({ field: fc.constant("amount" as const), value: anyAmount }),
  fc.record({ field: fc.constant("payment" as const), value: payment }),
  fc.record({ field: fc.constantFrom("requestHash" as const, "responseHash" as const, "gpuCheckHash" as const, "nonce" as const), value: bytes32 }),
  fc.record({ field: fc.constant("timestamp" as const), value: unixSeconds }),
);

function changeReceipt(r: Receipt, change: { field: string; value: unknown }): Receipt {
  if (change.field === "roleAndVersion") return { ...r, ...(change.value as { role: string; skillVersion: string }) };
  return { ...r, [change.field]: change.value } as Receipt;
}

/** The other valid signature of the same digest: s → n − s, v flipped (what OpenZeppelin's ECDSA refuses). */
function malleableTwin(signature: string): string {
  const r = signature.slice(2, 66);
  const s = BigInt(`0x${signature.slice(66, 130)}`);
  const v = Number.parseInt(signature.slice(130, 132), 16);
  return `0x${r}${(SECP256K1_N - s).toString(16).padStart(64, "0")}${(v === 27 ? 28 : 27).toString(16)}`;
}

/** One hex digit of the signature changed (to another hex digit). */
const signatureEdit = fc.record({ at: fc.integer({ min: 2, max: 131 }), digit: fc.integer({ min: 1, max: 15 }) });
const editSignature = (signature: string, e: { at: number; digit: number }) =>
  `${signature.slice(0, e.at)}${((Number.parseInt(signature[e.at]!, 16) + e.digit) % 16).toString(16)}${signature.slice(e.at + 1)}`;

async function neverThrows<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    throw new Error(`verification threw instead of refusing: ${error instanceof Error ? `${error.name}: ${error.message.split("\n")[0]}` : String(error)}`);
  }
}

describe("receipts (properties)", () => {
  it("sign then verify gives back the signer and the digest, also after a trip through receipts.jsonl", async () => {
    await fc.assert(
      fc.asyncProperty(signer, receipt, async (account, r) => {
        const signed = await signReceipt(r, account);
        const verified = await verifyReceipt(signed, { expectedSigner: account.address });
        expect(verified).toEqual({ ok: true, receiptHash: receiptHash(r), signer: account.address.toLowerCase(), receipt: r });
        const again = await verifyReceipt(signedReceiptFromJson(signedReceiptToJson(signed)));
        expect(again.ok && again.receiptHash).toBe(receiptHash(r));
      }),
      { numRuns: runs(100) },
    );
  });

  it("refuses the receipt after any change of any field (and never throws)", async () => {
    await fc.assert(
      fc.asyncProperty(signer, receipt, receiptChange, async (account, r, change) => {
        const changed = changeReceipt(r, change);
        fc.pre(JSON.stringify(changed) !== JSON.stringify(r));
        const signed = await signReceipt(r, account);
        const verified = await neverThrows(() => verifyReceipt({ ...signed, receipt: changed }));
        expect(verified.ok).toBe(false);
      }),
      { numRuns: runs(150) },
    );
  });

  it("refuses a signature with any hex digit changed, its malleable twin, another signer named, or another expected signer", async () => {
    await fc.assert(
      fc.asyncProperty(signer, signer, receipt, signatureEdit, async (account, other, r, edit) => {
        fc.pre(account.address !== other.address);
        const signed = await signReceipt(r, account);
        expect((await neverThrows(() => verifyReceipt({ ...signed, signature: editSignature(signed.signature, edit) }))).ok).toBe(false);
        expect((await verifyReceipt({ ...signed, signature: malleableTwin(signed.signature) })).ok).toBe(false);
        expect((await verifyReceipt({ ...signed, signer: other.address.toLowerCase() })).ok).toBe(false);
        expect((await verifyReceipt(signed, { expectedSigner: other.address })).ok).toBe(false);
      }),
      { numRuns: runs(100) },
    );
  });

  // Was a bug (docs/ai/journal/2026-12-04-fuzzts.md, bug 1): the schema took any base-units string of up
  // to 78 digits, so an amount of 2^256 or more made `receiptHash` (viem) throw inside `verifyReceipt`.
  // The schema now refuses it, and `verifyReceipt` returns { ok: false } on anything it cannot check.
  it("verifyReceipt refuses (never throws) a receipt whose amount is 2^256", async () => {
    const account = privateKeyToAccount(`0x${"01".padStart(64, "0")}`);
    const r: Receipt = { version: 1, role: "inference", skillVersion: "", payer: `0x${"11".repeat(20)}`, amount: "1", payment: "credit:abcdefgh", requestHash: `0x${"22".repeat(32)}`, responseHash: `0x${"33".repeat(32)}`, gpuCheckHash: `0x${"00".repeat(32)}`, timestamp: 0, nonce: `0x${"44".repeat(32)}` };
    const signed = await signReceipt(r, account);
    const verified = await neverThrows(() => verifyReceipt({ ...signed, receipt: { ...r, amount: (2n ** 256n).toString() } }));
    expect(verified.ok).toBe(false);
    expect(ReceiptSchema.safeParse({ ...r, amount: (2n ** 256n).toString() }).success).toBe(false);
    expect(ReceiptSchema.safeParse({ ...r, amount: "9".repeat(78) }).success).toBe(false);
    expect(ReceiptSchema.safeParse({ ...r, amount: (2n ** 256n - 1n).toString() }).success).toBe(true);
  });

  it("verifyReceipt never throws on any input (random values, or a signed receipt with any field replaced by anything)", async () => {
    const account = privateKeyToAccount(`0x${"01".padStart(64, "0")}`);
    const base = await signReceipt({ version: 1, role: "inference", skillVersion: "", payer: `0x${"11".repeat(20)}`, amount: "1", payment: "credit:abcdefgh", requestHash: `0x${"22".repeat(32)}`, responseHash: `0x${"33".repeat(32)}`, gpuCheckHash: `0x${"00".repeat(32)}`, timestamp: 0, nonce: `0x${"44".repeat(32)}` }, account);
    const fields = Object.keys(base.receipt);
    await fc.assert(
      fc.asyncProperty(fc.oneof(fc.anything(), fc.record({ field: fc.constantFrom(...fields), value: fc.anything() }).map(({ field, value }) => ({ ...base, receipt: { ...base.receipt, [field]: value } }))), async (input) => {
        const verified = await neverThrows(() => verifyReceipt(input));
        expect(typeof verified.ok).toBe("boolean");
      }),
      { numRuns: runs(300) },
    );
  });
});

const certificate: fc.Arbitrary<BirthCertificate> = fc.record({ agent: address, owner: address, templateHash: bytes32, rulesHash: bytes32, vault: address, bornAt: unixSeconds });
const certificateChange = fc.oneof(
  fc.record({ field: fc.constantFrom("agent" as const, "owner" as const, "vault" as const), value: address }),
  fc.record({ field: fc.constantFrom("templateHash" as const, "rulesHash" as const), value: bytes32 }),
  fc.record({ field: fc.constant("bornAt" as const), value: unixSeconds }),
);

describe("birth certificates (properties)", () => {
  it("sign then verify gives back the host and the digest; the expected host, vault and rules are checked", async () => {
    await fc.assert(
      fc.asyncProperty(signer, certificate, address, bytes32, async (host, c, otherVault, otherRules) => {
        const signed = await signBirthCertificate(c, host);
        expect(await verifyBirthCertificate(signed, { expectedHost: host.address, expectedVault: c.vault.toUpperCase().replace("0X", "0x"), expectedRulesHash: c.rulesHash })).toEqual({
          ok: true,
          digest: birthCertificateHash(c),
          host: host.address.toLowerCase(),
          certificate: c,
        });
        if (otherVault !== c.vault) expect((await verifyBirthCertificate(signed, { expectedVault: otherVault })).ok).toBe(false);
        if (otherRules !== c.rulesHash) expect((await verifyBirthCertificate(signed, { expectedRulesHash: otherRules })).ok).toBe(false);
      }),
      { numRuns: runs(100) },
    );
  });

  it("refuses the certificate after any change of any field, of the signature, or its malleable twin (and never throws)", async () => {
    await fc.assert(
      fc.asyncProperty(signer, certificate, certificateChange, signatureEdit, async (host, c, change, edit) => {
        const signed = await signBirthCertificate(c, host);
        const changed = { ...c, [change.field]: change.value };
        if (JSON.stringify(changed) !== JSON.stringify(c)) expect((await neverThrows(() => verifyBirthCertificate({ ...signed, certificate: changed }))).ok).toBe(false);
        expect((await neverThrows(() => verifyBirthCertificate({ ...signed, signature: editSignature(signed.signature, edit) }))).ok).toBe(false);
        expect((await verifyBirthCertificate({ ...signed, signature: malleableTwin(signed.signature) })).ok).toBe(false);
      }),
      { numRuns: runs(150) },
    );
  });
});
