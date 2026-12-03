import { keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { BRAND } from "../src/brand.ts";
import { EIP712_DOMAIN, EIP712_DOMAIN_TYPE, recoverDigestSigner } from "../src/eip712.ts";

const signer = privateKeyToAccount(keccak256(toBytes("sdk test: eip712 signer")));
const digest = keccak256(toBytes("a digest"));

describe("EIP-712 domain", () => {
  it("is the domain of contracts/src/libraries/Eip712.sol: name, version 1, chain 296, no verifying contract", () => {
    expect(EIP712_DOMAIN).toEqual({ name: BRAND.name, version: "1", chainId: 296 });
    expect(EIP712_DOMAIN_TYPE).toBe("EIP712Domain(string name,string version,uint256 chainId)");
  });
});

describe("recoverDigestSigner", () => {
  it("recovers the signer of a digest, in lowercase", async () => {
    const signature = await signer.sign({ hash: digest });
    expect(await recoverDigestSigner(digest, signature)).toEqual({ ok: true, signer: signer.address.toLowerCase() });
  });

  it("refuses what OpenZeppelin's ECDSA refuses: a wrong length, v not 27 or 28, a high or zero s", async () => {
    const signature = await signer.sign({ hash: digest });
    expect((await recoverDigestSigner(digest, signature.slice(0, 130))).ok).toBe(false);
    expect((await recoverDigestSigner(digest, `${signature.slice(0, 130)}01`)).ok).toBe(false);
    const r = signature.slice(2, 66);
    const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
    const s = BigInt(`0x${signature.slice(66, 130)}`);
    const highS = `0x${r}${(n - s).toString(16).padStart(64, "0")}1b`;
    expect(await recoverDigestSigner(digest, highS)).toEqual({ ok: false, reason: "the signature's s is zero or too high (malleable)" });
    expect((await recoverDigestSigner(digest, `0x${r}${"0".repeat(64)}1b`)).ok).toBe(false);
  });

  it("does not throw on a signature that recovers no key", async () => {
    const result = await recoverDigestSigner(digest, `0x${"00".repeat(32)}${"00".repeat(31)}011b`);
    expect(result.ok).toBe(false);
  });
});
