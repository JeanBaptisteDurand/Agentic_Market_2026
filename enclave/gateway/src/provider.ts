/**
 * The second link: the model provider's GPU machine (spec S2 § 2, ARCHITECTURE § 2 link 1).
 *
 * Before forwarding anything, the gateway verifies RedPill's ACI attestation with the official
 * `@phala/aci-verifier` 0.11.1 (`connectAci`):
 * - `GET <base>/v1/aci/attestation?nonce=<64 hex>` with a fresh nonce (so an old report cannot be
 *   replayed); the TDX quote is verified to Intel's root (`@phala/dcap-qvl`), the keyset binding
 *   recomputed for our nonce, its expiry checked, the compose measured into RTMR3 and, when the
 *   list is set, compared with the accepted compose hashes (an *admitted setting*: it is in our
 *   compose, so in our own measurement);
 * - the connection pins TLS to the attested keys; every request demands verified serving
 *   (`provider.aci_verified`) and a receipt, and each RedPill receipt is verified.
 *
 * The check is cached until it expires or is 10 minutes old, then redone. On any failure or
 * expiry the guard says no, and the gateway answers 503 and forwards NOTHING (I2).
 */
import { canonicalJsonBytes } from "@am/sdk";
import { sha256, type Hex } from "viem";
import type { Logger } from "@am/enclave-kit";

export const ACI_VERIFIER = "@phala/aci-verifier@0.11.1";

/** What a successful verification established. */
export type ProviderCheck = {
  provider: string;
  /** ms since epoch */
  verifiedAt: number;
  /** ms since epoch: the attested keyset's `not_after` */
  expiresAt: number;
  /** sha256 of the canonical JSON of the provider's attestation report. */
  reportHash: Hex;
  /** The provider gateway's compose hash measured in RTMR3. */
  composeHash: string | null;
  /** The verifier's verdict line (`VERIFIED (…)`). */
  verdict: string;
};

/** A verified, pinned channel to the provider. */
export type ProviderSession = {
  check: ProviderCheck;
  /** `fetch` pinned to the attested TLS keys, with verified serving demanded on every POST. */
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** Verifies the provider's signed receipt of one exchange (its `x-receipt-id`). */
  verifyReceipt(receiptId: string): Promise<{ ok: boolean; detail: string }>;
};

export interface ProviderVerifier {
  /** Verifies the provider now, with a fresh nonce. */
  verify(): Promise<{ ok: true; session: ProviderSession } | { ok: false; reason: string }>;
}

export type ProviderGuardOptions = {
  verifier: ProviderVerifier;
  /** Re-verify when the check is older than this (ms); default 10 min. */
  refreshMs?: number;
  /** After a failure, wait this long before trying again (ms); default 15 s. */
  retryMs?: number;
  now?: () => number;
  log?: Logger;
};

export class ProviderGuard {
  readonly #verifier: ProviderVerifier;
  readonly #refreshMs: number;
  readonly #retryMs: number;
  readonly #now: () => number;
  readonly #log: Logger | undefined;
  #session: ProviderSession | null = null;
  #failure: { reason: string; at: number } | null = null;
  #verifying: Promise<void> | null = null;

  constructor(options: ProviderGuardOptions) {
    this.#verifier = options.verifier;
    this.#refreshMs = options.refreshMs ?? 10 * 60_000;
    this.#retryMs = options.retryMs ?? 15_000;
    this.#now = options.now ?? Date.now;
    this.#log = options.log;
  }

  /** The current verified session, if it is still valid (not expired, not too old). */
  current(): ProviderSession | null {
    const s = this.#session;
    if (!s) return null;
    const now = this.#now();
    if (now >= s.check.expiresAt || now - s.check.verifiedAt >= this.#refreshMs) return null;
    return s;
  }

  /** Drops the session (a receipt did not verify, the provider answered oddly): the next call re-verifies. */
  invalidate(reason: string): void {
    this.#session = null;
    this.#failure = { reason, at: this.#now() };
    this.#log?.warn("provider.invalidated", { reason });
  }

  /** A valid session, verifying again when needed; or why there is none. */
  async ensure(): Promise<{ ok: true; session: ProviderSession } | { ok: false; reason: string }> {
    const current = this.current();
    if (current) return { ok: true, session: current };
    if (this.#failure && this.#now() - this.#failure.at < this.#retryMs) {
      return { ok: false, reason: `model provider not verified: ${this.#failure.reason}` };
    }
    this.#verifying ??= (async () => {
      try {
        const result = await this.#verifier.verify();
        if (result.ok && this.#now() < result.session.check.expiresAt) {
          this.#session = result.session;
          this.#failure = null;
          this.#log?.info("provider.verified", { provider: result.session.check.provider, reportHash: result.session.check.reportHash });
        } else {
          this.#session = null;
          this.#failure = { reason: result.ok ? "the provider's attestation is expired" : result.reason, at: this.#now() };
          this.#log?.warn("provider.refused", { reason: this.#failure.reason });
        }
      } catch {
        this.#session = null;
        this.#failure = { reason: "the provider's attestation could not be checked", at: this.#now() };
        this.#log?.warn("provider.refused", { reason: this.#failure.reason });
      }
    })().finally(() => {
      this.#verifying = null;
    });
    await this.#verifying;
    const session = this.current();
    return session ? { ok: true, session } : { ok: false, reason: `model provider not verified: ${this.#failure?.reason ?? "unknown"}` };
  }
}

/** The report hash: sha256 of the canonical JSON of the provider's report (integers only; otherwise its JSON text). */
export function reportHashOf(report: unknown): Hex {
  try {
    return sha256(canonicalJsonBytes(report));
  } catch {
    return sha256(new TextEncoder().encode(JSON.stringify(report)));
  }
}

/** The ACI report checks that must each be an explicit "pass" (I2): hardware root, binding, expiry, compose. */
export const REQUIRED_ACI_CHECKS = ["id-1", "id-2", "id-3", "id-4"] as const;

/** The real verifier: `connectAci` of `@phala/aci-verifier` 0.11.1 (Node transport, pinned TLS). */
export function createAciVerifier(options: {
  /** RedPill's OpenAI-compatible base, e.g. `https://api.redpill.ai/v1`. */
  baseURL: string;
  /** The accepted compose hashes of RedPill's gateway (64 hex digits each); empty: measured, not pinned. */
  acceptedComposeHashes: readonly string[];
  timeoutMs?: number;
  provider?: string;
}): ProviderVerifier {
  type Connection = Awaited<ReturnType<(typeof import("@phala/aci-verifier/node"))["connectAci"]>>;
  let connection: Connection | null = null;
  return {
    async verify() {
      try {
        if (connection === null) {
          const { connectAci } = await import("@phala/aci-verifier/node");
          connection = await connectAci({
            baseURL: options.baseURL,
            ...(options.acceptedComposeHashes.length > 0 ? { policy: { acceptedComposeHashes: options.acceptedComposeHashes.map((h) => h.replace(/^0x/, "").toLowerCase()) } } : {}),
            serving: { requireVerified: true, requireReceipt: true },
            timeoutMs: options.timeoutMs ?? 15_000,
          });
        } else {
          await connection.refresh();
        }
        const identity = connection.identity;
        // Whatever the verdict says, the hardware root (id-1), the binding to our nonce (id-2), the
        // expiry (id-3) and the compose measurement (id-4) must each be an explicit "pass": connectAci
        // 0.11.1 already requires them, but this wrapper does not rely on it, so a "PARTIAL" verdict
        // (a check skipped, nothing failed) is refused (gap H2). Any other failed line is refused too,
        // except the channel pin (id-6), which the pinned transport enforces itself.
        const lines = identity.transcript.lines;
        const missing = REQUIRED_ACI_CHECKS.filter((id) => lines.find((l) => l.id === id)?.status !== "pass");
        const failed = lines.filter((l) => l.status === "fail" && l.id !== "id-6").map((l) => l.id);
        const refused = [...new Set([...missing, ...failed])];
        if (refused.length > 0) return { ok: false, reason: refused.map((id) => `${id} failed`).join(", ") };
        const conn = connection;
        return {
          ok: true,
          session: {
            check: {
              provider: options.provider ?? "redpill",
              verifiedAt: identity.verifiedAt,
              expiresAt: identity.expiresAt,
              reportHash: reportHashOf(identity.report),
              composeHash: identity.composeHash,
              verdict: identity.transcript.verdict.line,
            },
            fetch: (input, init) => conn.fetch(input, init),
            async verifyReceipt(receiptId) {
              const audit = await conn.verifyReceipt(receiptId);
              return { ok: audit.transcript.verdict.verified, detail: audit.transcript.verdict.line };
            },
          },
        };
      } catch (error) {
        connection = null;
        const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code: unknown }).code) : "error";
        return { ok: false, reason: `ACI verification failed (${code})` };
      }
    },
  };
}
