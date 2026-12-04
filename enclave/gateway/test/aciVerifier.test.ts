/**
 * Invariant audit (docs/invariants.md, I2): the real `createAciVerifier` wrapper, which the
 * other I2 tests replace with a fake verifier. `@phala/aci-verifier/node` is mocked (no
 * network): we check what the wrapper asks the library for, and that every failure it can see
 * becomes "not verified", so the guard forwards nothing.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const connectAci = vi.fn();
vi.mock("@phala/aci-verifier/node", () => ({ connectAci }));

const { ProviderGuard, createAciVerifier } = await import("../src/provider.ts");

type Line = { id: string; status: "pass" | "fail" | "skip" | "info" };

function connection(options: { verified?: boolean; lines?: Line[]; refresh?: () => Promise<void> } = {}) {
  const now = Date.now();
  const fetch = vi.fn(async () => new Response("{}"));
  return {
    fetch,
    refresh: vi.fn(options.refresh ?? (async () => undefined)),
    verifyReceipt: vi.fn(async () => ({ transcript: { verdict: { verified: true, line: "VERIFIED" } } })),
    identity: {
      verifiedAt: now,
      expiresAt: now + 3_600_000,
      report: { quote: "00" },
      composeHash: "ab".repeat(32),
      transcript: {
        verdict: { verified: options.verified ?? true, line: options.verified === false ? "NOT VERIFIED" : "VERIFIED (4 pass)" },
        lines: options.lines ?? [
          { id: "id-1", status: "pass" },
          { id: "id-2", status: "pass" },
          { id: "id-3", status: "pass" },
          { id: "id-4", status: "pass" },
        ],
      },
    },
  };
}

const options = { baseURL: "https://api.redpill.ai/v1", acceptedComposeHashes: [`0x${"AB".repeat(32)}`] };

beforeEach(() => {
  connectAci.mockReset();
});

describe("I2: the real ACI verifier wrapper", () => {
  it("asks for verified serving with receipts, and pins the accepted compose hashes (lower case, no 0x)", async () => {
    connectAci.mockResolvedValueOnce(connection());
    const result = await createAciVerifier(options).verify();
    expect(result.ok).toBe(true);
    expect(connectAci).toHaveBeenCalledTimes(1);
    expect(connectAci.mock.calls[0]?.[0]).toMatchObject({
      baseURL: options.baseURL,
      policy: { acceptedComposeHashes: ["ab".repeat(32)] },
      serving: { requireVerified: true, requireReceipt: true },
    });
  });

  it("a library refusal (a fake or expired provider proof) is 'not verified', and the guard gives no session", async () => {
    connectAci.mockRejectedValue(Object.assign(new Error("quote did not verify"), { code: "attestation_verification" }));
    const verifier = createAciVerifier(options);
    expect(await verifier.verify()).toEqual({ ok: false, reason: "ACI verification failed (attestation_verification)" });
    const guard = new ProviderGuard({ verifier, retryMs: 0 });
    const ensured = await guard.ensure();
    expect(ensured.ok).toBe(false);
    expect(guard.current()).toBeNull();
  });

  it("a transcript with a failed check (other than the channel pin the library enforces itself) is refused", async () => {
    const lines: Line[] = [
      { id: "id-1", status: "pass" },
      { id: "id-2", status: "pass" },
      { id: "id-3", status: "pass" },
      { id: "id-4", status: "pass" },
      { id: "id-5", status: "fail" },
    ];
    connectAci.mockResolvedValueOnce(connection({ verified: false, lines }));
    expect(await createAciVerifier(options).verify()).toEqual({ ok: false, reason: "id-5 failed" });
  });

  // Hardening gap H2 (docs/invariants.md, closed): a verdict "not verified" with no failed line
  // (id-1, the hardware root, skipped: "PARTIAL") must be refused by the wrapper itself, not only
  // because connectAci 0.11.1 throws unless id-1 to id-4 pass.
  it("a 'PARTIAL' verdict (hardware root skipped, nothing failed) is refused (hardening H2)", async () => {
    connectAci.mockResolvedValueOnce(connection({ verified: false, lines: [{ id: "id-1", status: "skip" }, { id: "id-2", status: "pass" }] }));
    expect(await createAciVerifier(options).verify()).toEqual({ ok: false, reason: "id-1 failed, id-3 failed, id-4 failed" });
  });

  it("each of id-1 to id-4 must be an explicit pass, even under a verdict that says verified (H2)", async () => {
    const all: Line[] = [
      { id: "id-1", status: "pass" },
      { id: "id-2", status: "pass" },
      { id: "id-3", status: "pass" },
      { id: "id-4", status: "pass" },
    ];
    for (const id of ["id-1", "id-2", "id-3", "id-4"]) {
      for (const status of ["skip", "info", "fail", "missing"] as const) {
        const lines = status === "missing" ? all.filter((l) => l.id !== id) : all.map((l) => (l.id === id ? { id, status } : l));
        connectAci.mockResolvedValueOnce(connection({ verified: true, lines }));
        expect(await createAciVerifier(options).verify(), `${id} ${status}`).toEqual({ ok: false, reason: `${id} failed` });
      }
    }
  });

  it("the channel pin (id-6) failing and custody (id-5) skipped do not refuse when id-1 to id-4 pass (the library's live transcript)", async () => {
    const lines: Line[] = [
      { id: "id-1", status: "pass" },
      { id: "id-2", status: "pass" },
      { id: "id-3", status: "pass" },
      { id: "id-4", status: "pass" },
      { id: "id-5", status: "skip" },
      { id: "id-6", status: "fail" },
    ];
    connectAci.mockResolvedValueOnce(connection({ verified: false, lines }));
    expect((await createAciVerifier(options).verify()).ok).toBe(true);
  });

  it("a refresh that fails drops the connection: the next verification connects again from scratch", async () => {
    const first = connection({
      refresh: async () => {
        throw Object.assign(new Error("rotated"), { code: "identity_expired" });
      },
    });
    connectAci.mockResolvedValueOnce(first).mockResolvedValueOnce(connection());
    const verifier = createAciVerifier(options);
    expect((await verifier.verify()).ok).toBe(true);
    expect(await verifier.verify()).toEqual({ ok: false, reason: "ACI verification failed (identity_expired)" });
    expect((await verifier.verify()).ok).toBe(true);
    expect(connectAci).toHaveBeenCalledTimes(2);
  });

  it("the session's fetch is the pinned connection's fetch (never a plain fetch)", async () => {
    const c = connection();
    connectAci.mockResolvedValueOnce(c);
    const result = await createAciVerifier(options).verify();
    if (!result.ok) throw new Error("expected a session");
    await result.session.fetch("https://api.redpill.ai/v1/chat/completions", { method: "POST", body: "{}" });
    expect(c.fetch).toHaveBeenCalledTimes(1);
  });
});
