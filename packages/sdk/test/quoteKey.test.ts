import { describe, expect, it } from "vitest";
import { bytesToHex } from "viem";
import { quoteKey, quoteSignedLength } from "../src/index.ts";

/** The vector of contracts/test/EnclaveRegistry.t.sol (`vectorQuote`): byte i = (7i + 3) mod 256. */
function vectorQuote(version: 4 | 5): Uint8Array {
  const q = new Uint8Array(800);
  for (let i = 0; i < 800; i++) q[i] = (7 * i + 3) % 256;
  q[0] = version;
  q[1] = 0;
  if (version === 5) q.set([0x03, 0x00, 0x48, 0x02, 0x00, 0x00], 48);
  return q;
}

describe("quoteKey (EnclaveRegistry.quoteKey, REGISTRY-2)", () => {
  it("matches the contract on the shared vectors", () => {
    expect(quoteKey(vectorQuote(4))).toBe("0x0dc8c5effd230604ec5c9b1646ff0894b900ac2434d2e86a5990848f3e757d3b");
    expect(quoteKey(bytesToHex(vectorQuote(5)))).toBe("0x4e6f54568dfa2fc4931d7cb844632b93715ac7248be146cd710f82e9d45f7043");
    expect(quoteSignedLength(vectorQuote(5))).toBe(638);
  });

  it("keeps the key when bytes are appended or s is changed, and changes it with r or the report", () => {
    const q = vectorQuote(4);
    const key = quoteKey(q);
    expect(quoteKey(new Uint8Array([...q, 0]))).toBe(key);
    const otherS = q.slice();
    otherS[680] = otherS[680]! ^ 0xff;
    expect(quoteKey(otherS)).toBe(key);
    const otherSize = q.slice();
    otherSize[633] = otherSize[633]! ^ 0x01;
    expect(quoteKey(otherSize)).toBe(key);
    const otherR = q.slice();
    otherR[640] = otherR[640]! ^ 0x01;
    expect(quoteKey(otherR)).not.toBe(key);
    const otherReport = q.slice();
    otherReport[600] = otherReport[600]! ^ 0x01;
    expect(quoteKey(otherReport)).not.toBe(key);
  });

  it("refuses a short quote or an unknown version, as the contract does", () => {
    expect(() => quoteKey(vectorQuote(4).subarray(0, 699))).toThrow("TdxQuote: quote too short");
    const v3 = vectorQuote(4);
    v3[0] = 3;
    expect(() => quoteKey(v3)).toThrow("TdxQuote: unsupported quote version");
  });
});
