/**
 * The gateway's provider check in the rehearsal: a `ProviderVerifier` (the interface of
 * `enclave/gateway/src/provider.ts`) for the mock provider of `mockProvider.ts`, in place of
 * `createAciVerifier` (`@phala/aci-verifier` 0.11.1, which needs a real TDX quote signed to Intel's
 * root and RedPill's TLS keys: neither exists on this machine).
 *
 * What it checks, the same shape as the real one, so the gateway's guard runs unchanged:
 * - a fresh nonce per verification (32 random bytes), echoed by the attestation (no replay);
 * - the attestation signed by the pinned provider key (the stand-in for Intel's root and the
 *   accepted compose hashes);
 * - every required check (`REQUIRED_ACI_CHECKS`: id-1 to id-4) an explicit "pass", no "fail";
 * - not expired (`notAfter`);
 * - each provider receipt fetched and its signature checked (`verifyReceipt`).
 * Not checked (said in docs/rehearsal.md): the Intel signature and the TLS pin; the session's
 * `fetch` is a plain local fetch.
 */
import { randomBytes } from "node:crypto";
import { recoverMessageAddress, type Hex } from "viem";
import { attestationText } from "./mockProvider.ts";

type Gw = typeof import("../../../enclave/gateway/src/index.ts");
type ProviderVerifier = import("../../../enclave/gateway/src/index.ts").ProviderVerifier;

export function createRehearsalAciVerifier(gw: Gw, options: { baseURL: string; signer: `0x${string}`; fetch?: typeof globalThis.fetch }): ProviderVerifier {
  const fetchFn = options.fetch ?? globalThis.fetch;
  const origin = new URL(options.baseURL).origin;
  return {
    async verify() {
      try {
        const nonce = randomBytes(32).toString("hex");
        const response = await fetchFn(`${origin}/v1/aci/attestation?nonce=${nonce}`);
        if (!response.ok) return { ok: false, reason: `ACI verification failed (HTTP ${response.status})` };
        const doc = (await response.json()) as { signature: Hex; nonce: string; notAfter: number; lines: Array<{ id: string; status: string }>; composeHash: string; provider: string; report: unknown } & Record<string, unknown>;
        const { signature, ...fields } = doc;
        const signer = (await recoverMessageAddress({ message: attestationText(fields), signature })).toLowerCase();
        if (signer !== options.signer.toLowerCase()) return { ok: false, reason: "ACI verification failed (not the pinned provider key)" };
        if (doc.nonce !== nonce) return { ok: false, reason: "ACI verification failed (nonce)" };
        const missing = gw.REQUIRED_ACI_CHECKS.filter((id) => doc.lines.find((l) => l.id === id)?.status !== "pass");
        const failed = doc.lines.filter((l) => l.status === "fail").map((l) => l.id);
        const refused = [...new Set([...missing, ...failed])];
        if (refused.length > 0) return { ok: false, reason: refused.map((id) => `${id} failed`).join(", ") };
        const now = Date.now();
        if (doc.notAfter <= now) return { ok: false, reason: "the provider's attestation is expired" };
        return {
          ok: true,
          session: {
            check: { provider: "redpill", verifiedAt: now, expiresAt: doc.notAfter, reportHash: gw.reportHashOf(doc.report), composeHash: doc.composeHash, verdict: "VERIFIED (rehearsal stand-in: 4 pass)" },
            fetch: (input, init) => fetchFn(input, init),
            async verifyReceipt(receiptId) {
              const r = await fetchFn(`${origin}/v1/aci/receipts/${encodeURIComponent(receiptId)}`);
              if (!r.ok) return { ok: false, detail: `receipt HTTP ${r.status}` };
              const body = (await r.json()) as { id: string; signature: Hex };
              const by = (await recoverMessageAddress({ message: `receipt ${body.id}`, signature: body.signature })).toLowerCase();
              const ok = body.id === receiptId && by === options.signer.toLowerCase();
              return { ok, detail: ok ? "VERIFIED (rehearsal stand-in)" : "NOT VERIFIED (rehearsal stand-in)" };
            },
          },
        };
      } catch {
        return { ok: false, reason: "ACI verification failed (error)" };
      }
    },
  };
}
