import { hexToBytes, toHex } from "viem";
import { describe, expect, it } from "vitest";
import {
  HPKE_ENC_LENGTH,
  HpkeError,
  createRequestSealer,
  deriveHpkeKeyPair,
  generateHpkeKeyPair,
  hpkeOpen,
  hpkeSeal,
  openRequest,
  parseHpkePublicKey,
  sealRequest,
} from "../src/hpke.ts";

const text = (s: string) => new TextEncoder().encode(s);
const read = (b: Uint8Array) => new TextDecoder().decode(b);

describe("RFC 9180 test vector A.1.1 (DHKEM X25519, HKDF-SHA256, AES-128-GCM, base mode)", () => {
  // Public test vector values from RFC 9180, Appendix A.1.1 (sequence number 0).
  const IKM_R = "0x6db9df30aa07dd42ee5e8181afdb977e538f5e1fec8a06223f33f7013e525037";
  const ENC = "0x37fda3567bdbd628e88668c3c8d7e97d1d1253b6d4ea6d44c150f741f1bf4431";
  const INFO = "0x4f6465206f6e2061204772656369616e2055726e"; // "Ode on a Grecian Urn"
  const AAD = "0x436f756e742d30"; // "Count-0"
  const CT0 = "0xf938558b5d72f1a23810b4be2ab4f84331acc02fc97babc53a52ae8218a355a96d8770ac83d07bea87e13c512a";

  it("opens the RFC's first ciphertext", async () => {
    const recipient = await deriveHpkeKeyPair(hexToBytes(IKM_R));
    const plaintext = await hpkeOpen(
      recipient,
      { enc: hexToBytes(ENC), ciphertext: hexToBytes(CT0) },
      { info: hexToBytes(INFO), aad: hexToBytes(AAD) },
    );
    expect(read(plaintext)).toBe("Beauty is truth, truth beauty");
  });
});

describe("one message", () => {
  it("round-trips, with info and aad", async () => {
    const recipient = await generateHpkeKeyPair();
    expect(recipient.publicKey).toHaveLength(32);
    const sealed = await hpkeSeal(recipient.publicKey, text("prompt"), { aad: text("call-1") });
    expect(sealed.enc).toHaveLength(HPKE_ENC_LENGTH);
    expect(read(await hpkeOpen(recipient, sealed, { aad: text("call-1") }))).toBe("prompt");
  });

  it("refuses the wrong key, the wrong info or aad, and an altered message", async () => {
    const recipient = await generateHpkeKeyPair();
    const stranger = await generateHpkeKeyPair();
    const sealed = await hpkeSeal(recipient.publicKey, text("prompt"), { info: "channel-a", aad: text("call-1") });
    await expect(hpkeOpen(stranger, sealed, { info: "channel-a", aad: text("call-1") })).rejects.toThrow(HpkeError);
    await expect(hpkeOpen(recipient, sealed, { info: "channel-b", aad: text("call-1") })).rejects.toThrow(HpkeError);
    await expect(hpkeOpen(recipient, sealed, { info: "channel-a", aad: text("call-2") })).rejects.toThrow(HpkeError);
    const altered = { ...sealed, ciphertext: sealed.ciphertext.map((b, i) => (i === 0 ? b ^ 1 : b)) };
    await expect(hpkeOpen(recipient, altered, { info: "channel-a", aad: text("call-1") })).rejects.toThrow(HpkeError);
  });

  it("refuses a public key that is not 32 bytes", async () => {
    await expect(hpkeSeal(new Uint8Array(31), text("x"))).rejects.toThrow(HpkeError);
  });
});

describe("request and response (the bridge and the machine)", () => {
  it("lets only the sender of a request read its response", async () => {
    const machine = await generateHpkeKeyPair();
    const request = await sealRequest(machine.publicKey, text('{"model":"deepseek"}'));
    expect(request.message.length).toBe(HPKE_ENC_LENGTH + 20 + 16);

    const opened = await openRequest(machine, request.message);
    expect(read(opened.plaintext)).toBe('{"model":"deepseek"}');
    const response = await opened.sealResponse(text('{"answer":42}'));
    expect(read(await request.openResponse(response))).toBe('{"answer":42}');

    // Another request's context cannot read this response.
    const other = await sealRequest(machine.publicKey, text("other"));
    await expect(other.openResponse(response)).rejects.toThrow(HpkeError);
  });

  it("refuses an altered response or request, and a request for another machine", async () => {
    const machine = await generateHpkeKeyPair();
    const request = await sealRequest(machine.publicKey, text("prompt"));
    const opened = await openRequest(machine, request.message);
    const response = await opened.sealResponse(text("answer"));
    await expect(request.openResponse(response.map((b, i) => (i === response.length - 1 ? b ^ 1 : b)))).rejects.toThrow(HpkeError);
    await expect(request.openResponse(response.subarray(0, 20))).rejects.toThrow(HpkeError);
    await expect(openRequest(machine, request.message.map((b, i) => (i === 40 ? b ^ 1 : b)))).rejects.toThrow(HpkeError);
    await expect(openRequest(await generateHpkeKeyPair(), request.message)).rejects.toThrow(HpkeError);
  });

  it("a request sealer gives its enc before the plaintext, seals once with that context, and the machine answers it", async () => {
    const machine = await generateHpkeKeyPair();
    const aad = text("POST /sealed/v1");
    const sealer = await createRequestSealer(machine.publicKey, { aad });
    expect(sealer.enc.length).toBe(HPKE_ENC_LENGTH);
    // the plaintext may name the enc (a credit proof v2 signs it): it is the head of the sealed message
    const request = await sealer.seal(text(`{"enc":"${toHex(sealer.enc)}"}`));
    expect(toHex(request.message.subarray(0, HPKE_ENC_LENGTH))).toBe(toHex(sealer.enc));
    const opened = await openRequest(machine, request.message, { aad });
    expect(read(opened.plaintext)).toBe(`{"enc":"${toHex(sealer.enc)}"}`);
    expect(read(await request.openResponse(await opened.sealResponse(text("ok"))))).toBe("ok");
    // one request per context: a second seal is refused (the machine would not open it)
    await expect(sealer.seal(text("again"))).rejects.toThrow(HpkeError);
    // the enc handed out is a copy: changing it changes nothing in the sealed message
    sealer.enc.fill(0);
    expect(toHex(request.message.subarray(0, HPKE_ENC_LENGTH))).not.toBe(toHex(sealer.enc));
    // each sealer has its own ephemeral key, and sealRequest is unchanged (one step, a fresh enc each time)
    const other = await createRequestSealer(machine.publicKey, { aad });
    expect(toHex(other.enc)).not.toBe(toHex(request.message.subarray(0, HPKE_ENC_LENGTH)));
    const direct = await sealRequest(machine.publicKey, text("q"), { aad });
    expect(read((await openRequest(machine, direct.message, { aad })).plaintext)).toBe("q");
    await expect(openRequest(machine, direct.message)).rejects.toThrow(HpkeError);
  });

  it("puts the 16-byte response nonce first", async () => {
    const machine = await generateHpkeKeyPair();
    const request = await sealRequest(machine.publicKey, text("q"));
    const opened = await openRequest(machine, request.message, { randomBytes: (n) => new Uint8Array(n).fill(9) });
    const response = await opened.sealResponse(text("a"));
    expect(toHex(response.subarray(0, 16))).toBe(`0x${"09".repeat(16)}`);
    expect(response.length).toBe(16 + 1 + 16);
    expect(read(await request.openResponse(response))).toBe("a");
  });
});

describe("public key from chain", () => {
  it("reads 0x + 64 hex digits", async () => {
    const pair = await generateHpkeKeyPair();
    expect(parseHpkePublicKey(toHex(pair.publicKey))).toEqual(pair.publicKey);
    expect(() => parseHpkePublicKey("0x1234")).toThrow(HpkeError);
  });
});
