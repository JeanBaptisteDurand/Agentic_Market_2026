/**
 * Tests written by the mutation lane (docs/mutation.md): each kills a mutant of a guard that
 * survived every other test of this package. The mutant's id is in the test's name.
 */
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { ProviderBudget } from "../src/budget.ts";
import { CREDIT_PACK_TTL_SECONDS, CreditBook } from "../src/credits.ts";
import { ProviderGuard, type ProviderSession, type ProviderVerifier } from "../src/provider.ts";

/** A verifier whose sessions last `lifetimeMs` from their verification; counts its calls. */
function verifierOf(now: () => number, lifetimeMs: number) {
  const self = {
    calls: 0,
    async verify(): Promise<{ ok: true; session: ProviderSession }> {
      self.calls++;
      const verifiedAt = now();
      return {
        ok: true,
        session: {
          check: { provider: "redpill", verifiedAt, expiresAt: verifiedAt + lifetimeMs, reportHash: `0x${"ab".repeat(32)}`, composeHash: null, verdict: "VERIFIED (4 pass)" },
          fetch: async () => new Response("{}"),
          verifyReceipt: async () => ({ ok: true, detail: "" }),
        },
      };
    },
  } satisfies ProviderVerifier & { calls: number };
  return self;
}

describe("the provider guard (I2), the cases the other tests left open", () => {
  it("M098: a session whose attestation expires before the refresh time is not used past its expiry", async () => {
    let t = 1_000_000;
    const verifier = verifierOf(() => t, 60_000);
    const guard = new ProviderGuard({ verifier, now: () => t, refreshMs: 10 * 60_000, retryMs: 0 });
    expect((await guard.ensure()).ok).toBe(true);
    t += 60_000; // the attestation's end, well within the 10 minutes
    expect(guard.current()).toBeNull();
    expect((await guard.ensure()).ok).toBe(true);
    expect(verifier.calls).toBe(2);
  });

  it("M099: a verification already expired when it lands is refused", async () => {
    let t = 1_000_000;
    const verifier = verifierOf(() => t, 0);
    const guard = new ProviderGuard({ verifier, now: () => t, retryMs: 0 });
    const result = await guard.ensure();
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.reason).toMatch(/expired/);
    t += 1;
  });

  it("M100: a session is verified again once it is older than the refresh time, even if its attestation lasts longer", async () => {
    let t = 1_000_000;
    const verifier = verifierOf(() => t, 24 * 3_600_000);
    const guard = new ProviderGuard({ verifier, now: () => t, refreshMs: 10 * 60_000, retryMs: 0 });
    expect((await guard.ensure()).ok).toBe(true);
    t += 10 * 60_000;
    expect(guard.current()).toBeNull();
    expect((await guard.ensure()).ok).toBe(true);
    expect(verifier.calls).toBe(2);
  });
});

describe("credit packs, the cases the other tests left open", () => {
  it("M102: a pack past its expiry spends nothing, and spends just before", async () => {
    const account = privateKeyToAccount(generatePrivateKey());
    let t = 1_796_900_000_000;
    const book = new CreditBook({ machine: account.address.toLowerCase() as `0x${string}`, signer: account, now: () => t, requireProof: false });
    const payer = { accountId: "0.0.8001", evmAddress: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" as const };
    const { token } = await book.issue({ payer, model: "m", requests: 10, perRequest: 15_000n, purchaseTx: "0.0.7000-1796900000-000000042" });
    t += CREDIT_PACK_TTL_SECONDS * 1000 - 1000;
    const before = await book.use(token, { model: "m", body: {} });
    expect("use" in before).toBe(true);
    if ("use" in before) before.use.release();
    t += 1000;
    expect(await book.use(token, { model: "m", body: {} })).toEqual({ refused: "credit pack expired" });
  });
});

describe("the provider budget, the cases the other tests left open", () => {
  it("M110: a spent day tells the caller to come back after 00:00 UTC (not to send a shorter request)", () => {
    const budget = new ProviderBudget({ dailyMicroUsd: 1_000n, now: () => Date.parse("2026-12-04T12:00:00Z") });
    const first = budget.hold(1_000n);
    if (!first.ok) throw new Error("refused");
    first.hold.settle(1_000n);
    const refused = budget.hold(1n);
    expect(refused.ok).toBe(false);
    expect(refused.ok ? "" : refused.reason).toMatch(/is spent: no request is forwarded until 00:00 UTC/);
  });
});
