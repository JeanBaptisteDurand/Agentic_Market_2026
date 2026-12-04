/**
 * Red team, second round, goal 6 (docs/security-review-2.md): the faucet's parallel transfers and
 * its give-back (PR 68).
 *
 * G2: a transfer that reached consensus and failed (its receipt says so) was `sent: "no"`, so the
 * faucet gave back the asker's whole reservation (client, address, device, network, the day's
 * count). But Hedera charged the faucet the transaction's fee. An address whose account refuses
 * the USDC (an existing account with no free token association slot, or one that requires the
 * receiver's signature) fails at consensus every time: its owner could ask again and again, at 8
 * transfers in flight, each one paid by the faucet, never counted, holding the 8 sending lanes the
 * honest grants wait for. Now such a failure is `"failed"`: nothing was given, so the day's count
 * comes back, but the asker's place in the window is kept (one try per 24 h).
 */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFaucetApp } from "../src/app.ts";
import { FaucetStore } from "../src/store.ts";
import * as transferModule from "../src/transfer.ts";
import { TransferError, type FaucetTransfer, type Grant } from "../src/transfer.ts";

const A = "0x1111111111111111111111111111111111111111";
const B = "0x2222222222222222222222222222222222222222";

/** What `hederaTransfer` throws for a receipt that names this status (the faucet's own classification). */
function receiptError(status: string, txId: string): TransferError {
  const classify = (transferModule as { transferErrorOfReceipt?: (status: string, txId: string) => TransferError }).transferErrorOfReceipt;
  // before the fix there was no classification: every failed receipt was "nothing sent"
  return classify ? classify(status, txId) : new TransferError("the transfer failed", "no", txId);
}

async function faucet(send: (g: Grant) => Promise<{ txId: string; account: string | null }>) {
  const store = new FaucetStore(await mkdtemp(join(tmpdir(), "faucet-redteam2-")));
  const grants: Grant[] = [];
  const transfer: FaucetTransfer = { funder: "0.0.5005", send: async (g) => (grants.push(g), send(g)) };
  const app = createFaucetApp({ store, transfer, clientAddress: () => "203.0.113.7", now: () => Date.parse("2026-12-05T10:00:00Z") });
  const ask = (address: string) => app.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address }) });
  return { store, grants, ask };
}

describe("G2: a transfer that fails at consensus (the faucet paid its fee)", () => {
  it("keeps the asker's place: an account that refuses the USDC cannot make the faucet pay fees again and again", async () => {
    const f = await faucet(async () => {
      throw receiptError("TOKEN_NOT_ASSOCIATED_TO_ACCOUNT", "0.0.5005-1796380000-000000011");
    });
    const first = await f.ask(A);
    expect(first.status).toBe(502);
    expect(((await first.json()) as { error: string }).error).toMatch(/nothing was sent/);
    // Before the fix: every ask reached Hedera (5 transfers, 5 fees, nothing counted).
    for (let i = 0; i < 4; i++) expect((await f.ask(A)).status).toBe(429);
    expect(f.grants).toHaveLength(1);
    // nothing was given: the day's count is not spent by it, and no served line (I12) names it
    const limits = await f.store.limits();
    expect(Object.values(limits.days)).toEqual([{ grants: 0, usdc: "0" }]);
    expect(await f.store.served()).toEqual([]);
  });

  it("held: a failure on the faucet's own side (its balance) gives everything back, as a precheck refusal does", async () => {
    let failing = true;
    const f = await faucet(async () => {
      if (failing) throw receiptError("INSUFFICIENT_TOKEN_BALANCE", "0.0.5005-1796380000-000000012");
      return { txId: "0.0.5005-1796380000-000000013", account: null };
    });
    expect((await f.ask(B)).status).toBe(502);
    failing = false;
    expect((await f.ask(B)).status).toBe(200);
    expect(f.grants).toHaveLength(2);
  });

  it("classifies a receipt: a recipient's refusal is 'failed', the faucet's own lack of funds is 'no'", () => {
    const classify = (transferModule as { transferErrorOfReceipt?: (status: string, txId: string) => TransferError }).transferErrorOfReceipt;
    expect(classify).toBeTypeOf("function");
    for (const status of ["TOKEN_NOT_ASSOCIATED_TO_ACCOUNT", "INVALID_SIGNATURE", "NO_REMAINING_AUTOMATIC_ASSOCIATIONS", "ACCOUNT_FROZEN_FOR_TOKEN"]) expect(classify!(status, "t").sent).toBe("failed");
    for (const status of ["INSUFFICIENT_TOKEN_BALANCE", "INSUFFICIENT_PAYER_BALANCE", "INSUFFICIENT_ACCOUNT_BALANCE"]) expect(classify!(status, "t").sent).toBe("no");
  });
});
