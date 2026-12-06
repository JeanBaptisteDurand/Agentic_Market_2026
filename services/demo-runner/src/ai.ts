/**
 * The site's AI chat (JB, 5/12): a visitor asks the private AI, with a working folder's text as
 * context, **sealed in the browser** to the gateway's admitted key. The visitor has no wallet: the
 * demo account pays, under strict caps, as it pays the sealed `trapped-demo` runs.
 *
 * What this service sees: a hash (`bodySha256`, the sha256 of the inner body the browser will
 * seal), a size, the sealed request's HPKE `enc` (a public value), and ciphertext. Never the
 * question, the folder, the answer, nor the visitor's address in a log (nothing is logged per request).
 *
 * - `GET /ai/health`: public values (configured, model, the gateway's admitted address, the shared
 *   test wallet that pays, the price of one unit, the day's AI spending and cap, the per-client limit).
 * - `POST /ai/credit` `{bodySha256, sealedBytes, enc}`: the units of a credit pack for one sealed
 *   question. The runner keeps the packs it bought (in memory: a restart buys a new one), counts the
 *   units it issued per pack (spent when issued: it never promises more than a pack has), buys a new
 *   pack in x402 when the current one cannot cover the call (the CLI's payer: I16 `payTo` = the
 *   admitted `inference` key and its ERC-8004 `agentWallet`, the exact pack price, the AI's day cap
 *   inside the demo's total), always with `{ "proof": "v2" }` and only from a gateway whose free
 *   `402` names that option (an older image is refused before anything is paid), and signs a
 *   **single-use** proof v2 (EIP-191, the gateway's format byte for byte: `<name> credit v2\n<pack
 *   id>\n0x<sha256 hex>\n0x<enc hex>\n<units>`, `creditProofMessageV2` of
 *   `enclave/gateway/src/credits.ts`): it names the one sealed message the browser will send (its
 *   `enc`) and its units, so the gateway serves it once. It can pay for a question it cannot read.
 *   A page loaded before the proof v2 sends no `enc`: it is told to reload (`400`).
 * - `POST /ai/sealed`: the sealed bytes, forwarded as they are to `<gateway>/sealed/v1`; the answer
 *   returned as it is (status, body, and only `Content-Type`, `Retry-After`, `X-Credit-Refused`). A
 *   `402` is passed through, never paid. Two relays per issued credit within 3 minutes (one retry).
 */
import { limitKeyOf } from "@am/faucet";
import { BRAND, aiSizeUnits, formatUsdc, toLongZeroAddress } from "@am/sdk";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Context } from "hono";
import { z } from "zod";
// The CLI's own client code, by path (as sealed.ts does): the machine check and the payer. Not the
// bridge's module (it reads the CLI's config at import, which the site's tests cannot load): its three
// small readers of the gateway's answers are restated below and tested equal to the bridge's.
import type { ChainReads } from "../../../packages/cli/src/chain.ts";
import { MachineRefusedError, verifyMachine, type VerifiedMachine } from "../../../packages/cli/src/machine.ts";
import { PaymentRefusedError, type X402Payer } from "../../../packages/cli/src/payments.ts";
import { SEALED_PATH } from "../../../packages/cli/src/sealed.ts";
import { AI_DAY_REFUSAL, type AiBudget } from "./budget.ts";

/** `POST /ai/credit` body: 1 KB at most. */
export const AI_CREDIT_BODY_MAX = 1024;
/** The sealed request's HPKE `enc` as `POST /ai/credit` takes it: `0x` and 64 lowercase hex digits (32 bytes, X25519). */
export const AI_ENC = /^0x[0-9a-f]{64}$/;
/** The largest sealed request relayed: 1 MB + 64 KiB (one or two size units: README). */
export const AI_SEALED_MAX = 1_000_000 + 64 * 1024;
/** The relay's limit (the gateway's own is 90 s). */
export const RELAY_TIMEOUT_MS = 100_000;
/** Relays per issued credit (the call, and one retry of it), within `RELAY_WINDOW_MS`. */
export const RELAYS_PER_CREDIT = 2;
export const RELAY_WINDOW_MS = 3 * 60_000;
/** A pack this close to its end is not used for a new credit (the call may still be on its way). */
export const PACK_MIN_LIFE_MS = 10 * 60_000;
/**
 * A relayed `402` about a pack's units is believed only once this many different visitors (by their
 * rate-limit key) reported it for that pack: the runner cannot read which token a sealed request
 * carries, so one visitor relaying an old, used-up pack's token must not retire the fresh pack its
 * credit came from (review of 5/12, finding 2).
 */
export const REPORTS_TO_CORRECT = 2;
/** The gateway's admission is read again this often (and whenever it expires). */
export const AI_REVERIFY_MS = 5 * 60_000;
const HOUR_MS = 3_600_000;
/** Clients remembered at once: a full table refuses new clients until entries expire (fails closed). */
const MAX_CLIENTS = 10_000;
/** The only headers of the gateway's answer passed to the browser. */
const RELAYED_HEADERS = ["content-type", "retry-after", "x-credit-refused"] as const;

/** `POST /v1/credits` answer (COMMON.md, "Credit token"), as the bridge reads it (`CreditResponseSchema`). */
const CreditResponseSchema = z.object({
  token: z.string().min(8).max(8192),
  requests: z.number().int().min(1).max(10_000),
  model: z.string().min(1).max(120),
  payer: z.string().min(1).max(64),
  expiresAt: z.iso.datetime({ offset: true }),
});

/** The pack id inside a credit token (`<base64url of canonical JSON>.<signature>`); null when it is not readable (the bridge's `creditPackId`). */
export function creditPackId(token: string): string | null {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  try {
    const fields = JSON.parse(Buffer.from(token.slice(0, dot), "base64url").toString("utf8")) as { id?: unknown };
    return typeof fields.id === "string" && /^[0-9a-f]{32}$/.test(fields.id) ? fields.id : null;
  } catch {
    return null;
  }
}

/** The units a pack has left, as the gateway's `X-Credit-Refused` says them; null for any other refusal (the bridge's `packUnitsLeft`). */
export function packUnitsLeft(refusal: string | null): number | null {
  if (refusal === null) return null;
  if (/^credit pack used up\b/.test(refusal)) return 0;
  const match = /^credit pack has (\d{1,6}) units? left\b/.exec(refusal);
  return match ? Number(match[1]) : null;
}

/** How long the free look at a gateway's pack offer (its `402`) may take; nothing is paid by then. */
export const AI_OFFER_TIMEOUT_MS = 15_000;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Whether a gateway's free `402` for `POST /v1/credits` offers packs whose calls need the proof v2:
 * its x402 requirements (the `PAYMENT-REQUIRED` header, base64 JSON; else the JSON body) declare,
 * in their Bazaar discovery, the body option `proof` with the value `"v2"` (where the kit puts the
 * gateway's `inputSchema`: `extensions.bazaar.schema.properties.input.properties.body.properties.proof.enum`,
 * enclave/gateway/src/gateway.ts). False: a readable x402 v2 offer without it (an image from before
 * 6/12, which ignores the option and sells a v1 pack). Null: no readable x402 v2 offer.
 */
export async function creditOfferNamesProofV2(response: Response): Promise<boolean | null> {
  const text = await response.text().catch(() => "");
  const header = response.headers.get("payment-required");
  let offer: unknown;
  try {
    offer = JSON.parse(header === null ? text : Buffer.from(header, "base64").toString("utf8"));
  } catch {
    return null;
  }
  if (!isRecord(offer) || offer["x402Version"] !== 2 || !Array.isArray(offer["accepts"]) || offer["accepts"].length === 0) return null;
  let option: unknown = offer;
  for (const key of ["extensions", "bazaar", "schema", "properties", "input", "properties", "body", "properties", "proof", "enum"]) option = isRecord(option) ? option[key] : undefined;
  return Array.isArray(option) && option.includes("v2");
}

/** True when a credit token's pack requires the proof v2 (`proof: "v2"` in its JSON, enclave/gateway/src/credits.ts). */
export function creditPackRequiresV2(token: string): boolean {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return false;
  try {
    return (JSON.parse(Buffer.from(token.slice(0, dot), "base64url").toString("utf8")) as { proof?: unknown }).proof === "v2";
  } catch {
    return false;
  }
}

/**
 * The message the payer signs for one call, the gateway's proof v2 (`x-credit-proof`): the pack, the
 * body's hash, the sealed message's HPKE `enc` and the units the call takes. Single use: the gateway
 * serves one message per `enc`.
 */
export function aiCreditProofMessage(packId: string, bodySha256: string, enc: string, units: number): string {
  return `${BRAND.name} credit v2\n${packId}\n${bodySha256.toLowerCase()}\n${enc.toLowerCase()}\n${units}`;
}

/**
 * The refusal of a gateway whose packs are v1 only (an image from before 6/12), seen on its free
 * `402` before anything is paid: nothing is bought from that gateway (its address: a new image has a
 * new key, read again every `AI_REVERIFY_MS`). No `Retry-After`: the refusal lasts until the new image
 * is admitted, an operator's step no client can time. The site shows it in its "not switched on" line.
 */
export const AI_GATEWAY_V1_ONLY = "the AI gateway runs an older image without the single-use credit proof: the chat stays off until its new image is admitted on Hedera";

/**
 * The `400` of `POST /ai/credit` without `enc`, all else right: a page loaded before the proof v2,
 * which cannot seal one. The page shows it as it is, inside its line "The private AI did not answer:
 * <error>. I answer from my script." (hence lowercase, no final period).
 */
export const AI_PAGE_OLDER = "this page is older than the chat: reload it";

/** A refusal the site may show: a status, a fixed short message, and maybe `Retry-After`. */
export class AiRelayError extends Error {
  override name = "AiRelayError";
  readonly status: 400 | 413 | 429 | 503 | 504;
  readonly retryAfter: number | null;
  constructor(status: AiRelayError["status"], message: string, retryAfter: number | null = null) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export type AiGrant = {
  token: string;
  proof: `0x${string}`;
  packId: string;
  payer: `0x${string}`;
  model: string;
  units: number;
  gateway: { address: `0x${string}` };
};

export type AiPackView = { id: string; gateway: `0x${string}`; requests: number; issued: number; expiresAt: number };

export type AiRelayDeps = {
  /** The gateway's public URL (`DEMO_RUNNER_GATEWAY_URL`): its `/attestation` must name a key admitted now for `inference`. */
  gatewayUrl: string;
  reads: ChainReads;
  fetch: typeof globalThis.fetch;
  /** The CLI's x402 payer, with the AI budget as its guard. */
  payer: X402Payer;
  /** The demo account: its EVM address (the packs' payer and the proofs' signer) and its `0.0.x`. */
  payerAddress: `0x${string}`;
  payerAccount: string;
  /** EIP-191 by the demo account's key. */
  signMessage: (message: string) => Promise<`0x${string}`>;
  model: string;
  /** The price of one pack of `model` (base units): any other amount is refused before signing. */
  packPrice: bigint;
  budget: AiBudget;
  now?: () => number;
  reverifyMs?: number;
  relayTimeoutMs?: number;
};

export type AiRelay = {
  /** The admitted gateway (address and role), or null when it cannot be verified now (5 s at most). */
  gateway(): Promise<{ address: `0x${string}`; role: "inference" } | null>;
  /**
   * The units of a pack for one call whose inner body hashes to `bodySha256`, whose sealed size is
   * `sealedBytes` and whose sealed message starts with `enc` (its HPKE `enc`): the proof v2 names it.
   */
  credit(bodySha256: string, sealedBytes: number, enc: string): Promise<AiGrant>;
  /**
   * Forwards sealed bytes to the gateway's `/sealed/v1` and returns its answer as it is (the three
   * headers only). A visitor who hangs up does not cut the call: every visitor shares one payer, and
   * the gateway counts a payer's calls left unpaid (5 a day, then that payer waits until 00:00 UTC),
   * so the call runs to its end (100 s at most); its unit was counted as spent when issued anyway.
   */
  relay(body: Uint8Array): Promise<Response>;
  /**
   * A relayed call's `402` named the units a pack has left, as reported by the visitor `reporter`
   * whose credit came from that pack: the local count follows it down (never up) once
   * `REPORTS_TO_CORRECT` different visitors reported it.
   */
  refused(packId: string, reason: string | null, reporter: string): void;
  packs(): AiPackView[];
};

type Pack = AiPackView & { token: string; reports: Set<string> };

export function createAiRelay(deps: AiRelayDeps): AiRelay {
  const now = deps.now ?? (() => Date.now());
  const reverifyMs = deps.reverifyMs ?? AI_REVERIFY_MS;
  const timeoutMs = deps.relayTimeoutMs ?? RELAY_TIMEOUT_MS;
  const gatewayUrl = deps.gatewayUrl.replace(/\/+$/, "");
  const ours = new Set([deps.payerAddress.toLowerCase(), toLongZeroAddress(deps.payerAccount), deps.payerAccount]);
  let packs: Pack[] = [];
  /** A gateway (its address) whose packs are v1 only (an older image): nothing is bought from it. */
  let v1Only: `0x${string}` | null = null;
  /** The gateway (its address) whose free `402` offered the proof v2: its next packs are bought without looking again. */
  let offersV2: `0x${string}` | null = null;
  let current: VerifiedMachine | null = null;
  let verifying: Promise<VerifiedMachine> | null = null;
  let buying: Promise<void> | null = null;

  /** A refusal is kept 30 s: a page polling `/ai/health` while the gateway is down does not hammer the relays. */
  let refusal: { until: number; error: AiRelayError } | null = null;

  async function verified(): Promise<VerifiedMachine> {
    const t = now();
    if (current !== null && t - current.verifiedAt < reverifyMs && current.expiresAt * 1000 > t) return current;
    if (refusal !== null && t < refusal.until) throw refusal.error;
    verifying ??= verifyMachine({ baseUrl: gatewayUrl, role: "inference", reads: deps.reads, fetch: deps.fetch, now })
      .then((machine) => {
        refusal = null;
        return (current = machine);
      })
      .catch((error: unknown) => {
        current = null;
        throw error;
      })
      .finally(() => {
        verifying = null;
      });
    try {
      return await verifying;
    } catch (error) {
      const refused =
        error instanceof MachineRefusedError && error.code === "not-admitted"
          ? new AiRelayError(503, "the AI gateway is not admitted on Hedera now: nothing was paid or sent", 30)
          : new AiRelayError(503, "the AI gateway cannot be verified on Hedera now: nothing was paid or sent", 30);
      refusal = { until: now() + 30_000, error: refused };
      throw refused;
    }
  }

  /** Packs of this gateway still usable for a new credit; spent, expired or another key's packs go. */
  function usable(gateway: `0x${string}`): Pack[] {
    const t = now();
    packs = packs.filter((p) => p.gateway === gateway && p.issued < p.requests && p.expiresAt - t > PACK_MIN_LIFE_MS);
    return packs;
  }

  /**
   * The free look before the first purchase from a gateway: its `402` must offer packs whose calls
   * need the proof v2, or nothing is paid (an older image would sell a v1 pack, never used here).
   */
  async function requireProofV2Offer(machine: VerifiedMachine): Promise<void> {
    if (offersV2 === machine.address) return;
    let response: Response;
    try {
      response = await deps.fetch(`${gatewayUrl}/v1/credits`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ model: deps.model, proof: "v2" }),
        signal: AbortSignal.timeout(AI_OFFER_TIMEOUT_MS),
      });
    } catch {
      throw new AiRelayError(503, "the AI gateway did not answer the credit purchase", 30);
    }
    if (response.status !== 402) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 503) throw new AiRelayError(503, "the AI gateway does not sell credit now (its model provider is not verified, or its day's budget is spent)", 30);
      throw new AiRelayError(503, `the AI gateway did not sell a credit pack (HTTP ${response.status})`, 30);
    }
    const offered = await creditOfferNamesProofV2(response);
    if (offered === null) throw new AiRelayError(503, "the AI gateway's price for a credit pack could not be read: nothing was paid", 30);
    if (!offered) {
      v1Only = machine.address;
      throw new AiRelayError(503, AI_GATEWAY_V1_ONLY);
    }
    offersV2 = machine.address;
  }

  async function buyPack(machine: VerifiedMachine): Promise<void> {
    // Cheap check first: a pack the day's AI budget cannot pay is never asked for.
    if ((await deps.budget.spentToday()) + deps.packPrice > deps.budget.cap) throw new AiRelayError(503, `${AI_DAY_REFUSAL}: try again after 00:00 UTC`);
    await requireProofV2Offer(machine);
    let paid;
    try {
      paid = await deps.payer.fetchPaying(
        `${gatewayUrl}/v1/credits`,
        // `proof: "v2"`: every call on the pack needs a single-use proof bound to its sealed message
        { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ model: deps.model, proof: "v2" }) },
        { role: "inference", agentId: machine.agentId, payee: machine.address, exactAmount: deps.packPrice, exactAmountSource: "of a credit pack of this model" },
      );
    } catch (error) {
      if (error instanceof PaymentRefusedError) {
        if (error.code === "over-daily-cap") throw new AiRelayError(503, error.message.includes(AI_DAY_REFUSAL) ? `${AI_DAY_REFUSAL}: try again after 00:00 UTC` : "the demo budget is spent");
        if (error.code === "pay-to-refused") throw new AiRelayError(503, "the AI gateway asked to be paid to an account that is not its admitted key (I16): nothing was paid");
        throw new AiRelayError(503, "the credit pack could not be paid", 30);
      }
      throw new AiRelayError(503, "the AI gateway did not answer the credit purchase", 30);
    }
    if (!paid.response.ok) {
      if (paid.payment) await deps.payer.releaseUnsettled(paid.payment);
      if (paid.response.status === 503) throw new AiRelayError(503, "the AI gateway does not sell credit now (its model provider is not verified, or its day's budget is spent)", 30);
      throw new AiRelayError(503, `the AI gateway did not sell a credit pack (HTTP ${paid.response.status})`, 30);
    }
    const parsed = CreditResponseSchema.safeParse(await paid.response.json().catch(() => null));
    if (!parsed.success) throw new AiRelayError(503, "the AI gateway's credit token is malformed", 30);
    const c = parsed.data;
    const id = creditPackId(c.token);
    const expiresAt = Date.parse(c.expiresAt);
    if (id === null || c.model !== deps.model || !ours.has(c.payer.toLowerCase()) || expiresAt - now() <= PACK_MIN_LIFE_MS) {
      throw new AiRelayError(503, "the AI gateway's credit pack is not the one paid for", 30);
    }
    if (!creditPackRequiresV2(c.token)) {
      // it offered the option and still sold a v1 pack (whose proofs are not single-use): this pack
      // is lost, never used, and no other is bought from this gateway
      v1Only = machine.address;
      throw new AiRelayError(503, AI_GATEWAY_V1_ONLY);
    }
    packs.push({ id, token: c.token, gateway: machine.address, requests: c.requests, issued: 0, expiresAt, reports: new Set() });
  }

  /** Issues `units` from a pack (the fullest pack is kept whole: the smallest that fits is used), buying one when none fits. */
  async function take(machine: VerifiedMachine, units: number): Promise<Pack> {
    let bought = false;
    for (let round = 0; round < 3; round++) {
      const fits = usable(machine.address)
        .filter((p) => p.requests - p.issued >= units)
        .sort((a, b) => a.requests - a.issued - (b.requests - b.issued));
      const pack = fits[0];
      if (pack !== undefined) {
        // counted as spent when issued, before any await: two credits at once never share the last units
        pack.issued += units;
        return pack;
      }
      if (buying === null) {
        if (bought) break;
        bought = true;
        buying = buyPack(machine).finally(() => {
          buying = null;
        });
      }
      await buying;
    }
    throw new AiRelayError(503, "the AI credit packs are busy: try again in a moment", 5);
  }

  return {
    async gateway() {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), 5_000)));
      try {
        const machine = await Promise.race([verified(), late]);
        return machine === null ? null : { address: machine.address, role: "inference" as const };
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    },

    async credit(bodySha256, sealedBytes, enc) {
      if (!/^0x[0-9a-f]{64}$/.test(bodySha256)) throw new AiRelayError(400, "bodySha256 must be 0x and 64 lowercase hex digits");
      if (!Number.isSafeInteger(sealedBytes) || sealedBytes < 1) throw new AiRelayError(400, "sealedBytes must be a positive integer");
      if (!AI_ENC.test(enc)) throw new AiRelayError(400, "enc must be 0x and 64 lowercase hex digits (the sealed request's HPKE enc, 32 bytes)");
      if (sealedBytes > AI_SEALED_MAX) throw new AiRelayError(413, `the sealed request is larger than ${AI_SEALED_MAX} bytes (1 MB + 64 KiB): nothing was paid`);
      const machine = await verified();
      if (machine.address === v1Only) throw new AiRelayError(503, AI_GATEWAY_V1_ONLY);
      const units = aiSizeUnits(sealedBytes);
      const pack = await take(machine, units);
      let proof: `0x${string}`;
      try {
        proof = await deps.signMessage(aiCreditProofMessage(pack.id, bodySha256, enc, units));
      } catch {
        // the units stay counted as issued: the local count never runs ahead of the gateway's
        throw new AiRelayError(503, "the credit proof could not be signed", 30);
      }
      return { token: pack.token, proof, packId: pack.id, payer: deps.payerAddress, model: deps.model, units, gateway: { address: machine.address } };
    },

    async relay(body) {
      await verified();
      const timeout = AbortSignal.timeout(timeoutMs);
      let response: Response;
      let bytes: Uint8Array;
      try {
        response = await deps.fetch(`${gatewayUrl}${SEALED_PATH}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: body as Uint8Array<ArrayBuffer>, signal: timeout });
        bytes = new Uint8Array(await response.arrayBuffer());
      } catch {
        if (timeout.aborted) throw new AiRelayError(504, `the AI gateway did not answer within ${Math.round(timeoutMs / 1000)} s`);
        throw new AiRelayError(503, "the AI gateway did not answer", 30);
      }
      const headers = new Headers();
      for (const name of RELAYED_HEADERS) {
        const value = response.headers.get(name);
        if (value !== null) headers.set(name, value);
      }
      const empty = response.status === 204 || response.status === 304;
      return new Response(empty ? null : (bytes as Uint8Array<ArrayBuffer>), { status: response.status, headers });
    },

    refused(packId, reason, reporter) {
      const left = packUnitsLeft(reason);
      if (left === null) return;
      const pack = packs.find((p) => p.id === packId);
      if (pack === undefined) return;
      // a pack issues at most `requests` credits, so this set stays small
      pack.reports.add(reporter);
      if (pack.reports.size >= REPORTS_TO_CORRECT) pack.issued = Math.max(pack.issued, pack.requests - left);
    },

    packs: () => packs.map(({ token: _token, reports: _reports, ...view }) => ({ ...view })),
  };
}

// ------------------------------------------------------------------ the routes

export type AiRoutesOptions = {
  /** Null while not configured: `/ai/credit` and `/ai/sealed` answer 503. */
  relay: AiRelay | null;
  budget: AiBudget;
  model: string;
  /** The price of one size unit of `model` (base units): `unitUsdc` on `/ai/health`. */
  unitPrice: bigint;
  /** The shared test wallet that pays (the demo account): named on the page, public values only. */
  payer: { account: string; address: `0x${string}` } | null;
  /** Size units per client per hour (default 8: one per question up to 1 MB sealed). */
  perClient?: number;
  /** Size units per hour, all clients together (default 40). */
  perHour?: number;
};

const CreditBodySchema = z.strictObject({
  bodySha256: z.string().regex(/^0x[0-9a-f]{64}$/),
  sealedBytes: z.number().int().min(1),
  /** The HPKE `enc` of the sealed request the browser will send (the proof v2 names it). */
  enc: z.string().regex(AI_ENC),
});
/** The same body without `enc`, as a page loaded before the proof v2 (6/12) sends it. */
const CreditBodyBeforeEncSchema = CreditBodySchema.omit({ enc: true });

/** The `/ai/*` routes, mounted by the app; `clientKey`, `now` and `redact` are the app's. */
export function createAiRoutes(options: AiRoutesOptions & { clientKey: (c: Context) => string; now: () => number; redact: (text: string) => string }): Hono {
  const perClient = options.perClient ?? 8;
  const perHour = options.perHour ?? 40;
  const { relay, now, redact } = options;
  /**
   * Units issued in the last hour, per client and all together: a question counts its size units
   * (2 over 1 MB + 16 KiB sealed), the units its credit spends (review of 5/12, finding 4).
   */
  type Hit = { at: number; units: number };
  const byClient = new Map<string, Hit[]>();
  let all: Hit[] = [];
  const unitsOf = (hits: Hit[]) => hits.reduce((sum, h) => sum + h.units, 0);
  /** Relays each client may still make, per issued credit. */
  const grants = new Map<string, Array<{ until: number; left: number; units: number; packId: string }>>();
  const app = new Hono();

  // Errors are the contract's only (400, 413, 429, 503, 504): an unexpected one is a 503 with a short Retry-After.
  const internal = (c: Context) => {
    c.header("Retry-After", "30");
    return c.json({ error: "internal error: try again in a moment" }, 503);
  };
  const fail = (c: Context, error: unknown) => {
    if (error instanceof AiRelayError) {
      if (error.retryAfter !== null) c.header("Retry-After", String(error.retryAfter));
      return c.json({ error: redact(error.message) }, error.status);
    }
    return internal(c);
  };
  const retryIn = (from: number, t: number) => String(Math.max(1, Math.ceil((from + HOUR_MS - t) / 1000)));

  app.onError((_error, c) => internal(c));

  app.get("/health", async (c) => {
    let spent: bigint;
    try {
      spent = await options.budget.spentToday();
    } catch {
      // an unreadable budget refuses every purchase: shown as spent
      spent = options.budget.cap;
    }
    return c.json({
      ok: true,
      configured: relay !== null,
      model: relay !== null ? options.model : null,
      gateway: relay !== null ? await relay.gateway() : null,
      payer: relay !== null ? options.payer : null,
      unitUsdc: formatUsdc(options.unitPrice, { minFractionDigits: 2 }),
      today: { spentUsdc: formatUsdc(spent, { minFractionDigits: 2 }), capUsdc: formatUsdc(options.budget.cap, { minFractionDigits: 2 }) },
      perClient: { max: perClient, windowSeconds: HOUR_MS / 1000 },
    });
  });

  app.post("/credit", bodyLimit({ maxSize: AI_CREDIT_BODY_MAX, onError: (c) => c.json({ error: "body too large (1 KB at most)" }, 413) }), async (c) => {
    let body: z.infer<typeof CreditBodySchema>;
    try {
      const json: unknown = JSON.parse(await c.req.text());
      const parsed = CreditBodySchema.safeParse(json);
      if (!parsed.success) {
        // `enc` the only thing missing: a page from before the proof v2 (its line shows this as it is)
        if (CreditBodyBeforeEncSchema.safeParse(json).success) return c.json({ error: AI_PAGE_OLDER }, 400);
        return c.json({ error: 'the body must be {"bodySha256": "0x<64 lowercase hex>", "sealedBytes": <positive integer>, "enc": "0x<64 lowercase hex: the HPKE enc of the sealed request>"}' }, 400);
      }
      body = parsed.data;
    } catch {
      return c.json({ error: "the body is not JSON" }, 400);
    }
    if (body.sealedBytes > AI_SEALED_MAX) return c.json({ error: `the sealed request is larger than ${AI_SEALED_MAX} bytes (1 MB + 64 KiB): nothing was paid` }, 413);
    if (relay === null) return c.json({ error: "the AI chat is not configured" }, 503);

    const t = now();
    const client = limitKeyOf(options.clientKey(c));
    const units = aiSizeUnits(body.sealedBytes);
    for (const [key, hits] of byClient) {
      const kept = hits.filter((h) => t - h.at < HOUR_MS);
      if (kept.length === 0) byClient.delete(key);
      else byClient.set(key, kept);
    }
    all = all.filter((h) => t - h.at < HOUR_MS);
    const mine = byClient.get(client) ?? [];
    if (unitsOf(mine) + units > perClient) {
      c.header("Retry-After", mine.length > 0 ? retryIn(mine[0]!.at, t) : "3600");
      return c.json({ error: `${perClient} questions per visitor per hour (a question over 1 MB counts twice): try again later` }, 429);
    }
    if (!byClient.has(client) && byClient.size >= MAX_CLIENTS) {
      c.header("Retry-After", "60");
      return c.json({ error: "too many visitors right now: try again later" }, 429);
    }
    if (unitsOf(all) + units > perHour) {
      c.header("Retry-After", all.length > 0 ? retryIn(all[0]!.at, t) : "3600");
      return c.json({ error: "the demo's AI questions for this hour are used up: try again later" }, 429);
    }
    // Claimed before any await: questions sent at once see the claim.
    const hit: Hit = { at: t, units };
    byClient.set(client, [...mine, hit]);
    all.push(hit);
    let grant: AiGrant;
    try {
      grant = await relay.credit(body.bodySha256, body.sealedBytes, body.enc);
    } catch (error) {
      // nothing was issued: the question does not count
      const hits = byClient.get(client)?.filter((h) => h !== hit) ?? [];
      if (hits.length > 0) byClient.set(client, hits);
      else byClient.delete(client);
      const i = all.indexOf(hit);
      if (i >= 0) all.splice(i, 1);
      return fail(c, error);
    }
    const list = (grants.get(client) ?? []).filter((g) => g.until > t && g.left > 0);
    list.push({ until: t + RELAY_WINDOW_MS, left: RELAYS_PER_CREDIT, units: grant.units, packId: grant.packId });
    grants.set(client, list);
    return c.json(grant);
  });

  app.post("/sealed", bodyLimit({ maxSize: AI_SEALED_MAX, onError: (c) => c.json({ error: `the sealed request is larger than ${AI_SEALED_MAX} bytes (1 MB + 64 KiB)` }, 413) }), async (c) => {
    if (relay === null) return c.json({ error: "the AI chat is not configured" }, 503);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.length === 0) return c.json({ error: "empty body: the sealed request is expected" }, 400);
    const t = now();
    const client = limitKeyOf(options.clientKey(c));
    for (const [key, list] of grants) {
      const kept = list.filter((g) => g.until > t && g.left > 0);
      if (kept.length === 0) grants.delete(key);
      else grants.set(key, kept);
    }
    const open = grants.get(client) ?? [];
    const needed = aiSizeUnits(bytes.length);
    const grant = open.find((g) => g.units >= needed);
    if (grant === undefined) {
      if (open.length > 0) return c.json({ error: "the sealed request is larger than the size its credit was issued for" }, 413);
      c.header("Retry-After", "60");
      return c.json({ error: `ask for a credit first (POST /ai/credit): each credit allows ${RELAYS_PER_CREDIT} relays within ${RELAY_WINDOW_MS / 60_000} minutes` }, 429);
    }
    grant.left -= 1;
    try {
      const response = await relay.relay(bytes);
      if (response.status === 402) relay.refused(grant.packId, response.headers.get("x-credit-refused"), client);
      return response;
    } catch (error) {
      return fail(c, error);
    }
  });

  return app;
}
