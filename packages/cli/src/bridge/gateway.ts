/**
 * The bridge's side of the gateway (spec S3 § 2, ARCHITECTURE F2):
 * - at the session start and every 10 minutes: the gateway's key admitted for `inference`
 *   on Hedera (I1), its HPKE key from the chain, and its signed `/model-attestation`;
 * - per request: its **price by size** (the sdk's `aiSizePrice`: the model's unit price per started
 *   1 MB + 16 KiB of the sealed body, docs/contracts/enclave-api.md "Price by size"), checked
 *   against the I11 per-call cap before the wallet signs anything; then the units of a credit pack
 *   bought in x402 when needed (I16, I11; two packs at most per call), or one x402 payment of
 *   exactly that price for a call larger than a pack (11 or 12 units) or when a pack costs more than
 *   the per-call cap (GLM-5.3's 0.50 under the default 0.20); the request sealed to the admitted key, the answer opened,
 *   its receipt checked and kept, the counters updated.
 * No silent fallback: when the gateway refuses or fails, the client gets a clear error.
 * An answer lost on the way (a network error once the sealed body was sent, or a `200` whose body
 * breaks during its download) is asked for once more with the very same sealed bytes and no
 * payment header: the gateway keeps a charged answer a few minutes for exactly those bytes and
 * charges nothing again; a `402` then is never paid (docs/contracts/enclave-api.md).
 */
import {
  AI_PACK_UNITS,
  AI_REQUEST_MAX_BYTES,
  AI_SEALED_MAX_BYTES,
  AI_UNIT_PRICES,
  BRAND,
  INIT_WALLET_CAPS,
  aiSizeUnits,
  aiUnitPrice,
  formatMegabytes,
  formatUsdc,
  hashBody,
  sealedBytesOf,
  toLongZeroAddress,
} from "@am/sdk";
import { z } from "zod";
import type { ChainReads } from "../chain.ts";
import { envName, isSoldModel, soldModels } from "../config.ts";
import type { LeakCounter, ReceiptStore } from "../ledger.ts";
import {
  MachineRefusedError,
  checkModelAttestation,
  verifyMachine,
  type MachineRefusalCode,
  type ModelCheck,
  type VerifiedMachine,
} from "../machine.ts";
import { PaymentRefusedError, type PaymentRecord, type X402Payer } from "../payments.ts";
import { readTextIfExists, writeAtomic } from "../secureFile.ts";
import { SEALED_PATH, checkReceipt, openInner, sealInner, type ReceiptCheck, type SealedMessage } from "../sealed.ts";

/** The Anthropic version and beta headers the bridge forwards: 4 KB at most each (the sealed wrapping's budget, `AI_SEALED_MAX_BYTES`). */
export const MAX_FORWARDED_HEADER_BYTES = 4096;

/** Credit packs one call may buy: the first, and one more after the gateway refused a pack (402). */
export const MAX_PACKS_PER_CALL = 2;

/** Re-check the admission and the GPU link this often (spec S3 § 2). */
export const REVERIFY_MS = 10 * 60_000;

/** An error the bridge returns to its client, with its HTTP status. */
export class BridgeError extends Error {
  override name = "BridgeError";
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** `POST /v1/credits` answer (COMMON.md, "Credit token"). */
export const CreditResponseSchema = z.object({
  token: z.string().min(8).max(8192),
  requests: z.number().int().min(1).max(10_000),
  model: z.string().min(1).max(120),
  payer: z.string().min(1).max(64),
  expiresAt: z.iso.datetime({ offset: true }),
});

type CreditEntry = { model: string; gateway: string; token: string; remaining: number; expiresAt: string };
const CreditsFileSchema = z.object({
  version: z.literal(1),
  credits: z.array(z.object({ model: z.string(), gateway: z.string(), token: z.string(), remaining: z.number().int().min(0), expiresAt: z.string() })),
});

/**
 * Credit packs, per model and gateway key, kept in `credits.json` (0600) so a restart does not
 * waste them. `remaining` counts size units (a call of N started MB takes N); a call's units are
 * taken before it is sent (so two calls at once never count on the same units) and, until the call
 * ends, counted as **in flight** for its pack: a pack is only dropped as spent when nothing is in
 * flight on it, so a call that fails can always give its units back (`giveBack`); a call served
 * ends with `used`.
 */
function createCreditStore(path: string | null, now: () => number) {
  let entries: CreditEntry[] | null = null;
  /** Units taken by calls not yet ended, per token (in memory only). */
  const inFlight = new Map<string, number>();
  const flying = (token: string) => inFlight.get(token) ?? 0;
  const land = (token: string, units: number) => {
    const left = flying(token) - units;
    if (left > 0) inFlight.set(token, left);
    else inFlight.delete(token);
  };
  const load = async (): Promise<CreditEntry[]> => {
    if (entries !== null) return entries;
    entries = [];
    if (path !== null) {
      const text = await readTextIfExists(path);
      if (text !== null) {
        const parsed = CreditsFileSchema.safeParse(JSON.parse(text));
        if (parsed.success) entries = parsed.data.credits;
      }
    }
    return entries;
  };
  // One write at a time, each of the state at the time it runs: concurrent calls never leave an older state on disk.
  let writing: Promise<void> = Promise.resolve();
  const write = async () => {
    if (path !== null && entries !== null) await writeAtomic(path, `${JSON.stringify({ version: 1, credits: entries }, null, 2)}\n`);
  };
  const save = (): Promise<void> => {
    writing = writing.then(write, write);
    return writing;
  };
  const usable = (e: CreditEntry, model: string, gateway: string, units: number) => e.model === model && e.gateway === gateway && e.remaining >= units && Date.parse(e.expiresAt) > now();
  return {
    /** Takes `units` from a pack that still has them (the smallest that fits, so large packs stay whole); null when none has. */
    async take(model: string, gateway: string, units: number): Promise<CreditEntry | null> {
      const fits = (await load()).filter((e) => usable(e, model, gateway, units)).sort((a, b) => a.remaining - b.remaining);
      const entry = fits[0];
      if (entry === undefined) return null;
      entry.remaining -= units;
      inFlight.set(entry.token, flying(entry.token) + units);
      await save();
      return { ...entry };
    },
    /** Adds a pack; every other pack still usable is kept (only spent or expired ones go, never one with units in flight). */
    async put(entry: CreditEntry): Promise<void> {
      const list = await load();
      entries = [...list.filter((e) => e.token !== entry.token), entry].filter((e) => (e.remaining > 0 || flying(e.token) > 0) && Date.parse(e.expiresAt) > now());
      await save();
    },
    /** The gateway did not serve the call: its units go back to the pack. */
    async giveBack(token: string, units: number): Promise<void> {
      land(token, units);
      const entry = (await load()).find((e) => e.token === token);
      if (entry) {
        entry.remaining += units;
        await save();
      }
    },
    /** The call was served (or may have been): its units stay spent; a pack left empty with nothing in flight goes. */
    async used(token: string, units: number): Promise<void> {
      land(token, units);
      const list = await load();
      const entry = list.find((e) => e.token === token);
      if (entry && entry.remaining <= 0 && flying(token) === 0) {
        entries = list.filter((e) => e !== entry);
        await save();
      }
    },
    /**
     * The gateway refused this call's units and said how many the pack has left (`left`, from its
     * `X-Credit-Refused`): the call's units come back, and the local count follows the gateway's,
     * never above it (security review 2, goal 2, "What remains": a count left too high made a later
     * call drop the pack with its last units). A pack left with nothing, and nothing in flight, goes.
     */
    async correct(token: string, units: number, left: number): Promise<void> {
      land(token, units);
      const list = await load();
      const entry = list.find((e) => e.token === token);
      if (!entry) return;
      entry.remaining = Math.max(0, Math.min(entry.remaining + units, left));
      if (entry.remaining <= 0 && flying(token) === 0) entries = list.filter((e) => e !== entry);
      await save();
    },
    /** The gateway refused this pack (spent or unknown): only this one goes. */
    async drop(token: string): Promise<void> {
      inFlight.delete(token);
      entries = (await load()).filter((e) => e.token !== token);
      await save();
    },
  };
}

export type GatewayStatus = {
  state: "unverified" | "verified" | "refused";
  code: MachineRefusalCode | null;
  message: string;
  machine: { address: `0x${string}`; account: string | null; agentId: string | null; expiresAt: number } | null;
  gpu: ModelCheck | null;
  verifiedAt: number | null;
  receiptsChecked: number;
  receiptProblems: number;
};

export type PayerHandle = {
  payer: X402Payer;
  address: `0x${string}`;
  accountId: string;
  /** EIP-191 signature by the init wallet: the credit token's proof of possession (optional). */
  signMessage?: (message: string) => Promise<`0x${string}`>;
};

/**
 * The units a pack has left, as the gateway's refusal says them (`X-Credit-Refused`: "credit pack has
 * N units left, …" or "credit pack used up", `enclave/gateway/src/credits.ts`); null for any other
 * refusal (an unknown or expired pack, another payer: the pack is then dropped).
 */
export function packUnitsLeft(refusal: string | null): number | null {
  if (refusal === null) return null;
  if (/^credit pack used up\b/.test(refusal)) return 0;
  const match = /^credit pack has (\d{1,6}) units? left\b/.exec(refusal);
  return match ? Number(match[1]) : null;
}

/** The pack id inside a credit token (`<base64url of canonical JSON>.<signature>`); null when it is not readable. */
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

/** What the payer signs to prove it holds the token, for one request body (the gateway's `x-credit-proof`). */
export function creditProofMessage(packId: string, body: unknown): string {
  return `${BRAND.name} credit v1\n${packId}\n${hashBody(JSON.stringify(body ?? null))}`;
}

export type GatewayDeps = {
  gatewayUrl: string;
  gatewayKey: string | null;
  reads: ChainReads;
  fetch: typeof globalThis.fetch;
  /** The init wallet's payer (loaded on first use: it needs the wallet and its account). */
  getPayer: () => Promise<PayerHandle>;
  leaks: LeakCounter;
  receipts: ReceiptStore;
  creditsPath: string | null;
  /** Mirror node: the `0.0.x` of an EVM address (for the status); optional. */
  accountOf?: (address: string) => Promise<string | null>;
  /** I11: the init wallet's per-call cap (base units), applied to each call's price by size. Default 0.20 USDC. */
  perCallCap?: bigint;
  now?: () => number;
  reverifyMs?: number;
};

export type Completion = { status: number; body: unknown; receipt: ReceiptCheck };

export type GatewayClient = {
  ensureVerified(): Promise<VerifiedMachine>;
  status(): GatewayStatus;
  /**
   * `signal`: the local client's request. When it hangs up, the sealed request to the gateway is
   * cut too, so the gateway sees its caller gone: an x402 call is not settled; a credit pack's
   * unit is charged all the same since 5/12 (the pack was paid in advance, the kit's
   * `chargedWhenCallerGone`). The pack purchase and the verification, shared by every call, go on.
   */
  complete(path: "/v1/chat/completions" | "/v1/messages", body: Record<string, unknown>, headers?: Record<string, string>, signal?: AbortSignal): Promise<Completion>;
};

/** The models the gateway sells, with a price (`AI_UNIT_PRICES` of the sdk). */
function pricedModels(): string {
  return Object.keys(AI_UNIT_PRICES).join(", ");
}

const usdc = (amount: bigint) => formatUsdc(amount, { minFractionDigits: 2 });

/** The reason in the gateway's outer error body (`{ "error": "…" }`), when there is one. */
async function outerReason(response: Response): Promise<string | null> {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  return body !== null && typeof body.error === "string" ? body.error.slice(0, 300) : null;
}

/**
 * The gateway's replay refusal (`400`, "this sealed request was already served"): these very bytes
 * were answered once and that answer is no longer kept (its few minutes ran out, the cache was
 * full, or the answer was too large to keep). Reads the body: call it on a `400` only.
 */
async function alreadyServed(response: Response): Promise<boolean> {
  return response.status === 400 && /already served/.test((await outerReason(response)) ?? "");
}

/** The one resend a call may make of its sealed bytes, and the status the gateway gave it (null: none yet, or no answer). */
type Resend = { done: boolean; status: number | null };

export function createGatewayClient(deps: GatewayDeps): GatewayClient {
  const now = deps.now ?? (() => Date.now());
  const perCallCap = deps.perCallCap ?? INIT_WALLET_CAPS.perCall;
  const reverifyMs = deps.reverifyMs ?? REVERIFY_MS;
  const credits = createCreditStore(deps.creditsPath, now);
  let current: { machine: VerifiedMachine; gpu: ModelCheck & { ok: true } } | null = null;
  let inflight: Promise<VerifiedMachine> | null = null;
  const state: GatewayStatus = {
    state: "unverified",
    code: null,
    message: "not verified yet",
    machine: null,
    gpu: null,
    verifiedAt: null,
    receiptsChecked: 0,
    receiptProblems: 0,
  };

  const fresh = (): VerifiedMachine | null => {
    if (current === null) return null;
    const t = now();
    if (t - current.machine.verifiedAt >= reverifyMs) return null;
    if (current.machine.expiresAt * 1000 <= t) return null;
    if (Date.parse(current.gpu.expiresAt) <= t) return null;
    return current.machine;
  };

  async function verify(): Promise<VerifiedMachine> {
    try {
      const machine = await verifyMachine({ baseUrl: deps.gatewayUrl, role: "inference", knownKey: deps.gatewayKey, reads: deps.reads, fetch: deps.fetch, now });
      const account = deps.accountOf ? await deps.accountOf(machine.address).catch(() => null) : null;
      state.machine = { address: machine.address, account, agentId: machine.agentId, expiresAt: machine.expiresAt };
      const gpu = await checkModelAttestation(deps.fetch, deps.gatewayUrl, machine, now());
      state.gpu = gpu;
      if (!gpu.ok) throw new MachineRefusedError("gpu-unverified", `GPU link not verified: ${gpu.reason}. Nothing was sent.`);
      current = { machine, gpu };
      Object.assign(state, { state: "verified", code: null, message: "gateway machine verified on Hedera; GPU link verified", verifiedAt: machine.verifiedAt });
      return machine;
    } catch (error) {
      current = null;
      const code = error instanceof MachineRefusedError ? error.code : "unreachable";
      Object.assign(state, { state: "refused", code, message: error instanceof Error ? error.message : String(error) });
      if (code !== "gpu-unverified" && code !== "unreachable") state.gpu = null;
      if (code === "not-admitted" || code === "not-configured" || code === "not-deployed") state.machine = null;
      throw error;
    }
  }

  async function ensureVerified(): Promise<VerifiedMachine> {
    const machine = fresh();
    if (machine !== null) return machine;
    if (inflight === null) {
      inflight = verify().finally(() => {
        inflight = null;
      });
    }
    return inflight;
  }

  // One pack purchase at a time per model and gateway: parallel requests (a title and the main
  // turn) wait for it instead of each buying a pack.
  const buying = new Map<string, Promise<CreditEntry>>();

  /**
   * Takes `units` from a pack, buying a new pack when none has them left (the older ones are kept
   * for smaller calls). `call.bought` counts the packs this call has paid for: at most
   * `MAX_PACKS_PER_CALL` (waiting for another call's purchase is not one). Null when no pack holds
   * the units and none may be bought (`canBuy` false: the pack's price is above the per-call cap).
   */
  async function takeCredit(model: string, machine: VerifiedMachine, handle: PayerHandle, units: number, call: { bought: number; canBuy: boolean }): Promise<CreditEntry | null> {
    for (let round = 0; round < 4; round++) {
      const taken = await credits.take(model, machine.address, units);
      if (taken !== null) return taken;
      if (!call.canBuy) return null;
      const key = `${model}|${machine.address}`;
      let purchase = buying.get(key);
      if (purchase === undefined) {
        if (call.bought >= MAX_PACKS_PER_CALL) break;
        call.bought += 1;
        purchase = buyCredit(model, machine, handle).finally(() => buying.delete(key));
        buying.set(key, purchase);
      }
      await purchase;
    }
    throw new BridgeError(402, "credit-refused", `the credit packs bought for this call were taken by other calls at the same time, or refused; nothing more is paid; retry (${units} units needed)`);
  }

  async function buyCredit(model: string, machine: VerifiedMachine, handle: PayerHandle): Promise<CreditEntry> {
    let paid;
    try {
      paid = await handle.payer.fetchPaying(
        `${deps.gatewayUrl}/v1/credits`,
        { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ model }) },
        { role: "inference", agentId: machine.agentId, payee: machine.address },
      );
    } catch (error) {
      if (error instanceof PaymentRefusedError) throw new BridgeError(402, error.code, error.message);
      throw new BridgeError(502, "gateway-unreachable", "the gateway did not answer the credit purchase; no other provider is tried");
    }
    if (!paid.response.ok) {
      if (paid.payment) await handle.payer.releaseUnsettled(paid.payment);
      // a refusal to serve (I2, the day's provider budget) says why, as on the sealed route
      if (paid.response.status === 503) throw await outerError(paid.response);
      throw new BridgeError(502, "credit-error", `the gateway did not sell a credit pack (HTTP ${paid.response.status}); no other provider is tried`);
    }
    const parsed = CreditResponseSchema.safeParse(await paid.response.json().catch(() => null));
    if (!parsed.success) throw new BridgeError(502, "credit-error", "the gateway's credit token is malformed");
    const c = parsed.data;
    const ours = new Set([handle.address.toLowerCase(), toLongZeroAddress(handle.accountId), handle.accountId]);
    if (c.model !== model) throw new BridgeError(502, "credit-error", `the gateway sold a pack for ${c.model}, not ${model}`);
    if (!ours.has(c.payer.toLowerCase())) throw new BridgeError(502, "credit-error", "the gateway's credit token names another payer");
    if (Date.parse(c.expiresAt) <= now()) throw new BridgeError(502, "credit-error", "the gateway sold an expired credit pack");
    const entry = { model, gateway: machine.address, token: c.token, remaining: c.requests, expiresAt: c.expiresAt };
    await credits.put(entry);
    return entry;
  }

  return {
    ensureVerified,
    status: () => ({ ...state, machine: state.machine ? { ...state.machine } : null }),
    async complete(path, body, headers = {}, signal) {
      let machine: VerifiedMachine;
      try {
        machine = await ensureVerified();
      } catch (error) {
        if (error instanceof MachineRefusedError) {
          const status = error.code === "not-configured" || error.code === "not-deployed" ? 503 : error.code === "unreachable" ? 502 : 503;
          throw new BridgeError(status, error.code, `${error.message} (no other provider is tried)`);
        }
        throw error;
      }
      const model = body.model;
      if (typeof model !== "string" || !isSoldModel(model)) {
        throw new BridgeError(400, "unknown-model", `model ${JSON.stringify(model)} is not sold by the gateway; use one of: ${soldModels().map((m) => m.id).join(", ")}`);
      }
      const unitPrice = aiUnitPrice(model);
      if (unitPrice === null) throw new BridgeError(400, "unknown-model", `model ${JSON.stringify(model)} has no price at the gateway; use one of: ${pricedModels()}`);
      const forwarded: Record<string, unknown> = { ...body };
      delete forwarded.stream;
      delete forwarded.stream_options;
      // The body as sealed (it may differ from what the client sent): 12 MB at most, checked
      // before the wallet is opened, any credit is bought or anything is sealed.
      const forwardedBytes = Buffer.byteLength(JSON.stringify(forwarded), "utf8");
      if (forwardedBytes > AI_REQUEST_MAX_BYTES) {
        throw new BridgeError(413, "request-too-large", `the request is larger than ${AI_REQUEST_MAX_BYTES} bytes; nothing was sent or paid`);
      }
      for (const [name, value] of Object.entries(headers)) {
        if (Buffer.byteLength(value) > MAX_FORWARDED_HEADER_BYTES) throw new BridgeError(400, "invalid-request", `the ${name} header is longer than ${MAX_FORWARDED_HEADER_BYTES} bytes`);
      }

      // Price by size: the same sealed bytes the gateway will count (the inner request's JSON plus
      // the HPKE envelope), so the same units and the same price on both ends.
      const inner = (credit: Record<string, string>) => ({ v: 1 as const, method: "POST" as const, path, headers: { ...credit, ...headers }, body: forwarded });
      const sealedSize = (credit: Record<string, string>) => sealedBytesOf(Buffer.byteLength(JSON.stringify(inner(credit)), "utf8"));
      // I11, before anything is signed: the price of this size, at most the per-call cap.
      const checkCap = (bytes: number) => {
        const units = aiSizeUnits(bytes);
        const price = unitPrice * BigInt(units);
        if (price > perCallCap) {
          throw new BridgeError(
            402,
            "over-per-call-cap",
            `this request is ${formatMegabytes(bytes)} sealed: ${units} size units × ${usdc(unitPrice)} USDC = ${usdc(price)} USDC (${model} is priced per started MB), above the per-call cap of ${usdc(perCallCap)} USDC (I11). Nothing was signed or paid. ` +
              `To allow it, raise the cap: \`${BRAND.name} wallet caps --per-call ${usdc(price)}\` (then restart the bridge), or ${envName("CAP_PER_CALL")}=${usdc(price)} in the bridge's environment; or shorten the conversation (compact it or start a new one).`,
          );
        }
        return { units, price };
      };
      // Without the credit headers: the least this call can cost.
      const least = checkCap(sealedSize({}));
      const handle = await deps.getPayer().catch((error: unknown) => {
        throw new BridgeError(503, "wallet", error instanceof Error ? error.message : String(error));
      });
      if (least.units > AI_PACK_UNITS) return payPerCall(machine, handle, path, inner({}), forwarded, checkCap, signal);

      // A pack costs AI_PACK_UNITS units at once: when that is above the per-call cap (GLM-5.3's
      // 0.50 under the default 0.20), no pack is bought and a call that no held pack covers is paid
      // alone, in x402, at the exact price of its size (checked against the cap above).
      const call = { bought: 0, canBuy: unitPrice * BigInt(AI_PACK_UNITS) <= perCallCap };
      let units = least.units;
      let refused = 0;
      let resized = 0;
      for (;;) {
        const credit = await takeCredit(model, machine, handle, units, call);
        if (credit === null) return payPerCall(machine, handle, path, inner({}), forwarded, checkCap, signal);
        // Proof of possession: a stolen token is useless without the init wallet's signature.
        const packId = creditPackId(credit.token);
        const proves = packId !== null && handle.signMessage !== undefined;
        // The exact size with this token and a proof (always 65 bytes: 132 characters), before signing it.
        const exact = sealedSize({ "x-credit-token": credit.token, ...(proves ? { "x-credit-proof": `0x${"0".repeat(130)}` } : {}) });
        const needed = aiSizeUnits(exact);
        if (needed !== units) {
          await credits.giveBack(credit.token, units);
          checkCap(exact);
          if (needed > AI_PACK_UNITS) return payPerCall(machine, handle, path, inner({}), forwarded, checkCap, signal);
          // the token's length moves the size across a unit boundary: at most twice, then a clear error
          resized += 1;
          if (resized > 2) throw new BridgeError(500, "size-mismatch", `the sealed request's size keeps changing with the credit token (${units} → ${needed} units); nothing was sent`);
          units = needed;
          continue;
        }
        // Until the request is sent, any failure (signing the proof, sealing, the leak counter's
        // file) gives the units back: nothing reached the gateway (docs/load.md).
        const notSent = async (error: unknown): Promise<never> => {
          await credits.giveBack(credit.token, units);
          throw error;
        };
        const proof = proves ? await handle.signMessage!(creditProofMessage(packId!, forwarded)).catch(notSent) : null;
        const message = await sealInner(machine.hpkePublicKey, inner({ "x-credit-token": credit.token, ...(proof !== null ? { "x-credit-proof": proof } : {}) })).catch(notSent);
        // Cannot happen with the checks above (body ≤ 12 MB, headers bounded); never send what the gateway would refuse.
        if (message.sealed.message.length > AI_SEALED_MAX_BYTES || aiSizeUnits(message.sealed.message.length) !== units) {
          await credits.giveBack(credit.token, units);
          if (message.sealed.message.length > AI_SEALED_MAX_BYTES) throw new BridgeError(413, "request-too-large", `the sealed request is larger than ${AI_SEALED_MAX_BYTES} bytes; nothing was sent`);
          throw new BridgeError(500, "size-mismatch", "the sealed request's size differs from the one priced; nothing was sent");
        }
        await deps.leaks.recordEncrypted(machine, message.plaintext.length).catch(notSent);
        // One resend at most for this call, of these very bytes (docs/contracts/enclave-api.md, "A charged answer lost on the way").
        const resend: Resend = { done: false, status: null };
        let response: Response;
        try {
          response = await postSealed(message.sealed.message, signal);
        } catch {
          if (signal?.aborted) {
            // the client hung up: nothing is sent again. Since 5/12 the gateway charges a pack's unit
            // when its caller has gone (the kit's chargedWhenCallerGone), unless the bytes never
            // reached it; we cannot tell which, so the unit is counted as left here, and the
            // gateway's next refusal of this pack says how many it has (`correct`): nothing is lost
            await credits.giveBack(credit.token, units);
            throw new BridgeError(502, "gateway-unreachable", "the gateway did not answer; no other provider is tried");
          }
          // A network error once the bytes may have left: the very same bytes once more, with the
          // same credit token inside (nothing more is paid). The gateway serves its kept answer, or
          // the call it is still serving, or, if the first copy never reached it, serves it now.
          resend.done = true;
          try {
            response = await postSealed(message.sealed.message, signal);
          } catch {
            await credits.giveBack(credit.token, units);
            throw new BridgeError(502, "gateway-unreachable", "the gateway did not answer, also when the same sealed request was sent again (nothing more was paid); no other provider is tried");
          }
        }
        if (response.status === 402) {
          // The pack is spent, too small for this call, or refused: try once more (one new pack at
          // most). A pack the gateway says still has units keeps them, at the gateway's count, for
          // smaller calls; any other refused pack is dropped.
          const reason = response.headers.get("x-credit-refused");
          const left = packUnitsLeft(reason);
          if (left === null) await credits.drop(credit.token);
          else await credits.correct(credit.token, units, left);
          // never after a resend: what was sent again is never paid again (no new pack, no new bytes)
          if (resend.done) throw new BridgeError(402, "credit-refused", `the gateway refused the credit pack when the same sealed request was sent again after a network error${reason ? ` (${reason})` : ""}; nothing more is paid; retry`);
          refused += 1;
          if (refused >= 2) {
            throw new BridgeError(402, "credit-refused", `the gateway refused ${refused} credit packs for this call${reason ? ` (${reason})` : ""}; nothing more is paid`);
          }
          continue;
        }
        if (response.status !== 200) {
          if (resend.done && (await alreadyServed(response))) {
            // the first copy reached the gateway and was answered (charged, unless it was an error
            // answer), then the line broke, and that answer is no longer kept: its units stay spent
            await credits.used(credit.token, units);
            throw new BridgeError(502, "answer-lost", "the gateway answered this request, then the line broke, and it no longer keeps that answer (a charged answer is kept a few minutes): its units stay spent; nothing more was paid; retry");
          }
          if (resend.done && response.status === 409) {
            // The gateway's contract (docs/contracts/enclave-api.md, outer 409): these bytes are being
            // served now and another copy already waits for the answer. A waiting copy is the caller,
            // so the first copy settles when it is served: its units are spent at the gateway, and so
            // here (security review 2, goal 2, "What remains": they were given back, and the local
            // count of the pack ran ahead of the gateway's). One exception, accepted: if that waiting
            // copy hangs up before the answer (a proxy's retried copy on the same broken line), the
            // call has no caller again and is not charged (the kit's W1 rule), so the local pack stays
            // one call below the gateway's count until it expires; a later 402 cannot repair it (the
            // gateway refuses only a call larger than the units left). docs/security-review-2.md, goal 2.
            await response.body?.cancel().catch(() => {});
            await credits.used(credit.token, units);
            throw new BridgeError(502, "answer-lost", "the line broke, and the gateway is still serving this very request for another copy of it: it is charged once there, its units stay spent here; nothing more was paid; retry");
          }
          // Busy, or any other refusal of the envelope: the resend was not read. Whether the first
          // copy was served is not known (served before the line broke, or still running with its
          // caller gone and then not charged, or never arrived): its units are counted as left, and
          // the gateway's next refusal of this pack says how many it has (`correct`), so nothing is lost.
          await credits.giveBack(credit.token, units);
          throw await outerError(response);
        }
        const answer = await readAnswer(response, message.sealed.message, resend, signal);
        if (answer === null) {
          if (resend.status === 402) {
            // the resend found the pack spent or refused: drop it (a 200 was served: nothing comes back)
            await credits.drop(credit.token);
          } else {
            // a 200 is a served (charged) call: its units stay spent
            await credits.used(credit.token, units);
          }
          throw new BridgeError(502, "gateway-error", "the gateway's answer broke off on the way and could not be fetched again (its units stay spent; nothing more was paid); no other provider is tried");
        }
        let opened;
        try {
          opened = await openInner(message, answer);
        } catch (error) {
          // served or not, we cannot tell: the units stay spent
          await credits.used(credit.token, units);
          throw new BridgeError(502, "gateway-error", error instanceof Error ? error.message : "the gateway's answer cannot be read");
        }
        if (opened.status >= 400 && (opened.receipt === null || opened.receipt === undefined)) {
          // An error answer is not paid: no receipt, and the pack keeps its units.
          await credits.giveBack(credit.token, units);
          return { status: opened.status, body: opened.body, receipt: { ok: false, reason: "unpaid error answer" } };
        }
        await credits.used(credit.token, units);
        const receipt = await keepReceipt(opened.receipt, machine, handle, message, forwarded, unitPrice * BigInt(units));
        return { status: opened.status, body: opened.body, receipt };
      }
    },
  };

  /** POSTs sealed bytes to the gateway, as they are, with no payment header. */
  function postSealed(bytes: Uint8Array, signal?: AbortSignal): Promise<Response> {
    return deps.fetch(`${deps.gatewayUrl}${SEALED_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: bytes as Uint8Array<ArrayBuffer>,
      ...(signal ? { signal } : {}),
    });
  }

  /**
   * Reads a `200` answer's body. When the line breaks during the download (a charged answer), the
   * very same sealed bytes are sent once more, with no payment, unless the local client hung up or
   * this call already sent them again: the gateway keeps a charged answer a few minutes for
   * exactly those bytes and serves it again with nothing charged (docs/contracts/enclave-api.md,
   * "A charged answer lost on the way"). Anything but a `200` then (a `400`: no longer kept; a
   * `402`: the credit pack is spent or refused) is never paid; its status is left in
   * `resend.status`. Null when the answer could not be read.
   */
  async function readAnswer(response: Response, bytes: Uint8Array, resend: Resend, signal?: AbortSignal): Promise<Uint8Array | null> {
    try {
      return new Uint8Array(await response.arrayBuffer());
    } catch {
      if (signal?.aborted || resend.done) return null;
      resend.done = true;
      const again = await postSealed(bytes, signal).catch(() => null);
      if (again === null) return null;
      resend.status = again.status;
      if (again.status !== 200) {
        await again.body?.cancel().catch(() => {});
        return null;
      }
      return await again.arrayBuffer().then(
        (buffer) => new Uint8Array(buffer),
        () => null,
      );
    }
  }

  /** The outer error of the gateway (the envelope: busy, I2, budget spent, too large, other) as a bridge error. */
  async function outerError(response: Response): Promise<BridgeError> {
    if (response.status === 503) {
      // The kit answers a full machine with Retry-After; every other 503 is a refusal to serve (I2, not admitted, the day's provider budget).
      if (response.headers.get("retry-after") !== null) return new BridgeError(503, "gateway-busy", "the gateway is busy with other requests; retry in a few seconds (nothing was paid)");
      const reason = (await outerReason(response)) ?? "its model provider is not verified now (I2)";
      return new BridgeError(503, "gateway-refused", `the gateway refuses to serve: ${reason}; no other provider is tried`);
    }
    if (response.status === 413) return new BridgeError(413, "request-too-large", "the gateway refused the request as too large; nothing was paid");
    return new BridgeError(502, "gateway-error", `the gateway answered HTTP ${response.status}; no other provider is tried`);
  }

  /** Checks the gateway's receipt (signer, role, payer, request, and the amount of this size) and keeps it. */
  async function keepReceipt(raw: unknown, machine: VerifiedMachine, handle: PayerHandle, message: SealedMessage, forwarded: unknown, amount: bigint): Promise<ReceiptCheck> {
    let receipt = await checkReceipt(raw, { signer: machine.address, role: "inference", payer: handle.address, sent: message, sentBody: forwarded });
    if (receipt.ok && receipt.signed.receipt.amount !== amount.toString()) {
      receipt = { ok: false, reason: `the receipt says ${formatUsdc(BigInt(receipt.signed.receipt.amount))} USDC, the price of this size is ${formatUsdc(amount)} USDC` };
    }
    if (receipt.ok) {
      state.receiptsChecked += 1;
      await deps.receipts.append(receipt.signed);
    } else {
      state.receiptProblems += 1;
    }
    return receipt;
  }

  /**
   * A call larger than a pack (11 or 12 units): one x402 payment of exactly its price by size, on
   * the sealed request itself (I16 and I11 in the payer's hook; any other amount is refused before
   * signing).
   */
  async function payPerCall(
    machine: VerifiedMachine,
    handle: PayerHandle,
    path: string,
    request: { v: 1; method: "POST"; path: string; headers: Record<string, string>; body: unknown },
    forwarded: unknown,
    checkCap: (bytes: number) => { units: number; price: bigint },
    signal?: AbortSignal,
  ): Promise<Completion> {
    const message = await sealInner(machine.hpkePublicKey, request);
    if (message.sealed.message.length > AI_SEALED_MAX_BYTES) throw new BridgeError(413, "request-too-large", `the sealed request is larger than ${AI_SEALED_MAX_BYTES} bytes; nothing was sent`);
    const { price } = checkCap(message.sealed.message.length);
    await deps.leaks.recordEncrypted(machine, message.plaintext.length);
    // One resend at most for this call, of these very bytes and never with a payment (docs/contracts/enclave-api.md, "A charged answer lost on the way").
    const resend: Resend = { done: false, status: null };
    let paid: { response: Response; payment: PaymentRecord | null };
    try {
      paid = await handle.payer.fetchPaying(
        `${deps.gatewayUrl}${SEALED_PATH}`,
        { method: "POST", headers: { "content-type": "application/octet-stream" }, body: message.sealed.message as Uint8Array<ArrayBuffer>, ...(signal ? { signal } : {}) },
        { role: "inference", agentId: machine.agentId, payee: machine.address, exactAmount: price, exactAmountSource: `of this request's size (${formatMegabytes(message.sealed.message.length)})` },
      );
    } catch (error) {
      // A network error after the payment was signed and sent with the sealed bytes (the client
      // still there): the very same bytes once more, with no payment header. The gateway answers
      // its kept charged answer (or the call it is still serving), with its PAYMENT-RESPONSE, and
      // charges nothing again. Anything else is never paid: the payment stays counted (it may have settled).
      if (error instanceof PaymentRefusedError && error.unconfirmed !== null && !signal?.aborted) {
        resend.done = true;
        const again = await postSealed(message.sealed.message, signal).catch(() => null);
        const unconfirmed = `the payment of ${usdc(error.unconfirmed.amount)} USDC was signed and sent, then the line broke`;
        if (again === null) {
          throw new BridgeError(502, "gateway-unreachable", `${unconfirmed}, and the same sealed request sent again (with no payment) got no answer either: nothing more was paid; the payment stays counted today (check the payer's transfers on HashScan); no other provider is tried`);
        }
        if (again.status === 402) {
          await again.body?.cancel().catch(() => {});
          throw new BridgeError(502, "payment-unconfirmed", `${unconfirmed}, and the gateway keeps no charged answer for the same sealed request (it asks for a payment again, which is never made): nothing more was paid; the payment stays counted today (check the payer's transfers on HashScan); retry`);
        }
        if (await alreadyServed(again)) {
          throw new BridgeError(502, "answer-lost", `${unconfirmed}; the gateway answered this request, and it no longer keeps that answer (a charged answer is kept a few minutes): the payment was made and stays counted today (check the payer's transfers on HashScan); nothing more was paid; retry`);
        }
        if (again.status !== 200) throw await outerError(again);
        // a kept answer is a charged one: the payment stays counted (it is never released)
        paid = { response: again, payment: null };
      } else {
        if (error instanceof PaymentRefusedError) throw new BridgeError(402, error.code, error.message);
        throw new BridgeError(502, "gateway-unreachable", `the gateway did not answer the ${path} request; no other provider is tried`);
      }
    }
    const response = paid.response;
    if (response.status !== 200) {
      if (paid.payment) await handle.payer.releaseUnsettled(paid.payment);
      throw await outerError(response);
    }
    const answer = await readAnswer(response, message.sealed.message, resend, signal);
    if (answer === null) {
      throw new BridgeError(502, "gateway-error", "the gateway's answer broke off on the way and could not be fetched again (it was paid: check the payer's transfers on HashScan; nothing more was paid); no other provider is tried");
    }
    let opened;
    try {
      opened = await openInner(message, answer);
    } catch (error) {
      throw new BridgeError(502, "gateway-error", error instanceof Error ? error.message : "the gateway's answer cannot be read");
    }
    if (opened.status >= 400 && (opened.receipt === null || opened.receipt === undefined)) {
      // Not settled by the kit after an error answer: the day's count gets it back.
      if (paid.payment) await handle.payer.releaseUnsettled(paid.payment);
      return { status: opened.status, body: opened.body, receipt: { ok: false, reason: "unpaid error answer" } };
    }
    const receipt = await keepReceipt(opened.receipt, machine, handle, message, forwarded, price);
    return { status: opened.status, body: opened.body, receipt };
  }
}

/** One English line for the terminal: what was verified. */
export function describeGateway(status: GatewayStatus): string {
  if (status.state === "verified") {
    const gpu = status.gpu?.ok ? `GPU link verified ✓ (${status.gpu.provider})` : "GPU link ✗";
    return `Gateway machine verified on Hedera ✓ · ${gpu}`;
  }
  if (status.state === "refused") return `Gateway refused ✗: ${status.message}`;
  return "Gateway not verified yet";
}

