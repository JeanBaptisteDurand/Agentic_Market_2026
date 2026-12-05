/**
 * The sealed envelope given to a prepaid payment (6/12, lane creditproof): the gateway's credit
 * proof v2 names the sealed message's `enc`, so the kit hands `SealedRoute.prepaid` the `enc` of the
 * message it opened, the same bytes its replay guard keys the message by. A message answered once
 * is never paid again: its own bytes get the kept answer, without a second `prepaid` look-up.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { Machine, SealedEnvelope, SealedRoute } from "../src/machine.ts";
import { openSealedRequest, sealInnerRequest } from "../src/sealed.ts";
import { createTestMachine } from "../src/testing.ts";
import type { Price } from "../src/x402.ts";

const machines: Machine[] = [];
afterEach(() => {
  for (const m of machines.splice(0)) m.stop();
});

const PRICE: Price = {
  amount: 15_000n,
  resource: "https://machine.example/sealed/v1",
  description: "one call",
  discovery: { input: { v: 1, method: "POST", path: "/run", body: {} }, inputSchema: { type: "object" } },
};

const post = async (machine: Machine, message: Uint8Array): Promise<Response> =>
  machine.app.request("/sealed/v1", { method: "POST", body: message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream" } });

describe("SealedRoute.prepaid sees the sealed message's enc", () => {
  it("the enc given is the message's first 32 bytes; a resend of the same bytes is the kept answer, not a second payment", async () => {
    const seen: SealedEnvelope[] = [];
    let commits = 0;
    const route: SealedRoute = {
      price: () => PRICE,
      prepaid: async (_request, _price, envelope) => {
        seen.push(envelope);
        return {
          use: {
            payer: { accountId: "0.0.8001", evmAddress: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" },
            amount: 15_000n,
            payment: "credit:0123456789abcdef0123456789abcdef-1u",
            txId: "0.0.8001-1796900000-000000001",
            commit: () => void commits++,
            release: () => undefined,
            chargedWhenCallerGone: true,
          },
        };
      },
      handle: async () => ({ status: 200, body: { ok: true } }),
    };
    const t = await createTestMachine({ role: "skill:demo", config: { skillVersion: "1.0.0" } });
    machines.push(t.machine);
    t.machine.sealedRoute("/run", route);
    await t.boot();

    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { q: 1 }, headers: { "x-credit-token": "t" } });
    const head = `0x${Buffer.from(sealed.message.subarray(0, 32)).toString("hex")}`;
    expect((await openSealedRequest(t.machine.keys.hpke, sealed.message)).enc).toBe(head);

    const first = await post(t.machine, sealed.message);
    expect(first.status).toBe(200);
    expect((await sealed.openResponse(new Uint8Array(await first.arrayBuffer()))).status).toBe(200);
    expect(seen).toEqual([{ enc: head }]);
    expect(commits).toBe(1);

    const again = await post(t.machine, sealed.message);
    expect(again.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(commits).toBe(1);

    // another request has its own enc
    const other = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { q: 1 }, headers: { "x-credit-token": "t" } });
    expect((await post(t.machine, other.message)).status).toBe(200);
    expect(seen[1]?.enc).toBe(`0x${Buffer.from(other.message.subarray(0, 32)).toString("hex")}`);
    expect(seen[1]?.enc).not.toBe(head);
  });
});
