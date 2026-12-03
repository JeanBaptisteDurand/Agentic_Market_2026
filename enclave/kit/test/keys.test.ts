import { inspect } from "node:util";
import { hpkeOpen, hpkeSeal, recoverDigestSigner } from "@am/sdk";
import { bytesToHex, keccak256, toBytes } from "viem";
import { describe, expect, it } from "vitest";
import { createMachineKeys } from "../src/keys.ts";
import { reportDataBytes64, reportDataFor, reportDataMatches } from "../src/reportData.ts";
import { documentDigest, signDocument, verifyDocument } from "../src/signedJson.ts";
import { createLogger } from "../src/log.ts";
import { captureLogs, testKeys, testSecret } from "./helpers.ts";

describe("machine keys", () => {
  it("draws two fresh keys at each boot", async () => {
    const a = await createMachineKeys();
    const b = await createMachineKeys();
    expect(a.address).not.toBe(b.address);
    expect(a.hpkePublicKey).not.toBe(b.hpkePublicKey);
    expect(a.address).toMatch(/^0x[0-9a-f]{40}$/);
    expect(a.hpkePublicKey).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("signs with the secp256k1 key and opens HPKE with the X25519 key", async () => {
    const keys = await testKeys();
    const digest = keccak256(toBytes("hello"));
    const signature = await keys.account.sign({ hash: digest });
    const recovered = await recoverDigestSigner(digest, signature);
    expect(recovered).toEqual({ ok: true, signer: keys.address });
    const sealed = await hpkeSeal(keys.hpke.publicKey, toBytes("secret prompt"));
    expect(new TextDecoder().decode(await hpkeOpen(keys.hpke, sealed))).toBe("secret prompt");
  });

  it("never shows a private part when serialized or printed", async () => {
    const keys = await testKeys("printed");
    const secretHex = testSecret("printed").slice(2);
    expect(JSON.stringify(keys)).toBe(JSON.stringify({ address: keys.address, hpkePublicKey: keys.hpkePublicKey }));
    expect(inspect(keys, { depth: 10, showHidden: true })).not.toContain(secretHex);
    expect(JSON.stringify(keys.account)).not.toContain(secretHex);
    expect(bytesToHex(keys.privateKeyBytesForHederaSdk()).slice(2)).toBe(secretHex);
  });
});

describe("REPORTDATA", () => {
  it("equals the contracts formula on a fixed vector", () => {
    // Computed with the contract's own formula, outside this code:
    //   chisel eval 'sha256(abi.encodePacked(address(0x1f9840a85d5AF5bf1D1762F925BDADdC4201F984),
    //                bytes32(0x1111…11), "inference"))'
    // and again with `xxd -r -p | shasum -a 256` over the concatenated bytes.
    const value = reportDataFor("0x1f9840a85d5af5bf1d1762f925bdaddc4201f984", `0x${"11".repeat(32)}`, "inference");
    expect(value).toBe("0x678b79a1a0e21f93d6dc9a3b03d767d9c98f7b3522f2f4e899a2d5efe905fd4d");
    const skill = reportDataFor("0x1f9840a85d5af5bf1d1762f925bdaddc4201f984", `0x${"ab".repeat(32)}`, "skill:video-cut");
    expect(skill).toBe("0xa99a8828413ffba69ff4b96f36df11fb52ddf5819b54fe69cf53609db9a2888c");
  });

  it("is padded to the 64 bytes dstack attests, and checked strictly", () => {
    const value = reportDataFor("0x1f9840a85d5af5bf1d1762f925bdaddc4201f984", `0x${"11".repeat(32)}`, "inference");
    const attested = reportDataBytes64(value);
    expect(attested.length).toBe(64);
    expect(reportDataMatches(attested, value)).toBe(true);
    const tampered = attested.slice();
    tampered[63] = 1;
    expect(reportDataMatches(tampered, value)).toBe(false);
    expect(reportDataMatches(attested.slice(0, 32), value)).toBe(false);
  });

  it("refuses a bad role or key length", () => {
    expect(() => reportDataFor("0x1f9840a85d5af5bf1d1762f925bdaddc4201f984", "0x11", "inference")).toThrow();
    expect(() => reportDataFor("0x1f9840a85d5af5bf1d1762f925bdaddc4201f984", `0x${"11".repeat(32)}`, "root")).toThrow();
  });
});

describe("signed documents (EIP-191 over canonical JSON)", () => {
  it("signs and verifies, and refuses a changed field or another signer", async () => {
    const keys = await testKeys();
    const other = await testKeys("other");
    const doc = await signDocument({ v: 1, model: "z-ai/glm-5.3", requests: 10 }, keys.account);
    expect(await verifyDocument(doc, keys.address)).toEqual({ ok: true, signer: keys.address });
    expect((await verifyDocument({ ...doc, requests: 11 }, keys.address)).ok).toBe(false);
    expect((await verifyDocument(doc, other.address)).ok).toBe(false);
    // key order does not matter: the canonical JSON is what is signed
    expect(documentDigest({ b: 1, a: 2 })).toBe(documentDigest({ a: 2, b: 1 }));
  });
});

describe("logger", () => {
  it("keeps short scalar fields, drops content, scrubs registered secrets", () => {
    const { lines, sink } = captureLogs();
    const log = createLogger({ sink, now: () => new Date("2026-12-04T10:00:00Z") });
    const secret = testSecret("log");
    log.addSecret(secret);
    log.info("request.served", { route: "/v1/chat/completions", status: 200, bytes: 1234, ms: 87 });
    log.info("request.body", { body: '{"messages":[{"role":"user","content":"my secret plan"}]}' });
    log.warn("oops", { key: secret });
    expect(JSON.parse(lines[0]!)).toMatchObject({ event: "request.served", route: "/v1/chat/completions", status: 200, bytes: 1234 });
    expect(lines[1]).not.toContain("my secret plan");
    expect(lines.join("\n")).not.toContain(secret.slice(2));
  });
});
