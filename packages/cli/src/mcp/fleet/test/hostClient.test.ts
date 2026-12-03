import { deriveHpkeKeyPair, openRequest } from "@am/sdk";
import { keccak256, toBytes } from "viem";
import { describe, expect, it } from "vitest";
import { createFleetHostClient, HostCallError, SEALED_AAD } from "../hostClient.ts";

const HOST = "0x1111111111111111111111111111111111111111";

/** A fake host that answers the sealed envelope with the key it was given. */
async function fakeHost(options: { announcedKey?: Uint8Array; answer?: (inner: { method: string; path: string; body?: unknown }) => { status: number; body: unknown } } = {}) {
  const admitted = await deriveHpkeKeyPair(toBytes(keccak256(toBytes("host client test: admitted"))));
  const seen: Array<{ method: string; path: string; body?: unknown }> = [];
  const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    if (url.endsWith("/attestation")) return Response.json({ v: 1, role: "fleet-host", address: HOST, hpkePublicKey: "0x" + "99".repeat(32) });
    if (url.endsWith("/sealed/v1")) {
      const opened = await openRequest(admitted, new Uint8Array(init!.body as Uint8Array), { aad: SEALED_AAD });
      const inner = JSON.parse(new TextDecoder().decode(opened.plaintext)) as { method: string; path: string; body?: unknown };
      seen.push(inner);
      const reply = options.answer?.(inner) ?? { status: 404, body: { v: 1, error: { code: "unknown-agent", message: "no agent" } } };
      const sealed = await opened.sealResponse(new TextEncoder().encode(JSON.stringify({ v: 1, status: reply.status, headers: {}, body: reply.body, receipt: null })));
      return new Response(sealed as Uint8Array<ArrayBuffer>, { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  return { admitted, seen, fetch };
}

describe("the sealed client of the fleet host", () => {
  it("seals to the key admitted on EnclaveRegistry, never the one the machine announces", async () => {
    const host = await fakeHost();
    const asked: string[] = [];
    const client = createFleetHostClient({
      baseUrl: "https://fleet-host.example",
      fetch: host.fetch,
      reads: {
        isAdmitted: async (address, role) => {
          asked.push(`${address}|${role}`);
          return true;
        },
        admittedHpkeKey: async () => host.admitted.publicKey,
      },
    });
    await expect(client.activate("0x2222222222222222222222222222222222222222")).rejects.toMatchObject({ code: "unknown-agent", status: 404 });
    expect(asked).toEqual([`${HOST}|fleet-host`]);
    expect(host.seen).toEqual([{ v: 1, method: "POST", path: "/agents/0x2222222222222222222222222222222222222222/activate", headers: {} }]);
  });

  it("sends nothing to a host that is not admitted now", async () => {
    const host = await fakeHost();
    const client = createFleetHostClient({ baseUrl: "https://fleet-host.example", fetch: host.fetch, reads: { isAdmitted: async () => false, admittedHpkeKey: async () => host.admitted.publicKey } });
    await expect(client.launch({})).rejects.toBeInstanceOf(HostCallError);
    expect(host.seen).toEqual([]);
  });

  it("cannot be read by a machine that does not hold the admitted key", async () => {
    const host = await fakeHost();
    const other = await deriveHpkeKeyPair(toBytes(keccak256(toBytes("host client test: other"))));
    const client = createFleetHostClient({ baseUrl: "https://fleet-host.example", fetch: host.fetch, reads: { isAdmitted: async () => true, admittedHpkeKey: async () => other.publicKey } });
    await expect(client.launch({})).rejects.toThrow();
    expect(host.seen).toEqual([]);
  });
});
