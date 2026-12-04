/**
 * The bridge's side of the gateway (spec S3 § 2, ARCHITECTURE F2):
 * - at the session start and every 10 minutes: the gateway's key admitted for `inference`
 *   on Hedera (I1), its HPKE key from the chain, and its signed `/model-attestation`;
 * - per request: a credit pack bought in x402 when needed (I16, I11), the request sealed to
 *   the admitted key, the answer opened, its receipt checked and kept, the counters updated.
 * No silent fallback: when the gateway refuses or fails, the client gets a clear error.
 */
import { AI_REQUEST_MAX_BYTES, AI_SEALED_MAX_BYTES, BRAND, hashBody, toLongZeroAddress } from "@am/sdk";
import { z } from "zod";
import type { ChainReads } from "../chain.ts";
import { isSoldModel, soldModels } from "../config.ts";
import type { LeakCounter, ReceiptStore } from "../ledger.ts";
import {
  MachineRefusedError,
  checkModelAttestation,
  verifyMachine,
  type MachineRefusalCode,
  type ModelCheck,
  type VerifiedMachine,
} from "../machine.ts";
import { PaymentRefusedError, type X402Payer } from "../payments.ts";
import { readTextIfExists, writeAtomic } from "../secureFile.ts";
import { SEALED_PATH, checkReceipt, openInner, sealInner, type ReceiptCheck } from "../sealed.ts";

/** The Anthropic version and beta headers the bridge forwards: 4 KB at most each (the sealed wrapping's budget, `AI_SEALED_MAX_BYTES`). */
export const MAX_FORWARDED_HEADER_BYTES = 4096;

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

/** Credit packs, per model and gateway key, kept in `credits.json` (0600) so a restart does not waste them. */
function createCreditStore(path: string | null, now: () => number) {
  let entries: CreditEntry[] | null = null;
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
  const save = async () => {
    if (path !== null && entries !== null) await writeAtomic(path, `${JSON.stringify({ version: 1, credits: entries }, null, 2)}\n`);
  };
  const usable = (e: CreditEntry, model: string, gateway: string) => e.model === model && e.gateway === gateway && e.remaining > 0 && Date.parse(e.expiresAt) > now();
  return {
    async get(model: string, gateway: string): Promise<CreditEntry | null> {
      return (await load()).find((e) => usable(e, model, gateway)) ?? null;
    },
    /** Adds a pack; every other pack still usable is kept (only spent or expired ones go). */
    async put(entry: CreditEntry): Promise<void> {
      const list = await load();
      entries = [...list.filter((e) => e.token !== entry.token), entry].filter((e) => e.remaining > 0 && Date.parse(e.expiresAt) > now());
      await save();
    },
    /** One request of this pack was served. */
    async consume(token: string): Promise<void> {
      const entry = (await load()).find((e) => e.token === token);
      if (entry && entry.remaining > 0) {
        entry.remaining -= 1;
        await save();
      }
    },
    /** The gateway refused this pack (spent or unknown): only this one goes. */
    async drop(token: string): Promise<void> {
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
  now?: () => number;
  reverifyMs?: number;
};

export type Completion = { status: number; body: unknown; receipt: ReceiptCheck };

export type GatewayClient = {
  ensureVerified(): Promise<VerifiedMachine>;
  status(): GatewayStatus;
  complete(path: "/v1/chat/completions" | "/v1/messages", body: Record<string, unknown>, headers?: Record<string, string>): Promise<Completion>;
};

export function createGatewayClient(deps: GatewayDeps): GatewayClient {
  const now = deps.now ?? (() => Date.now());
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

  async function ensureCredit(model: string, machine: VerifiedMachine, handle: PayerHandle): Promise<CreditEntry> {
    const existing = await credits.get(model, machine.address);
    if (existing !== null) return existing;
    const key = `${model}|${machine.address}`;
    let purchase = buying.get(key);
    if (purchase === undefined) {
      purchase = buyCredit(model, machine, handle).finally(() => buying.delete(key));
      buying.set(key, purchase);
    }
    return purchase;
  }

  async function buyCredit(model: string, machine: VerifiedMachine, handle: PayerHandle): Promise<CreditEntry> {
    let paid;
    try {
      paid = await handle.payer.fetchPaying(
        `${deps.gatewayUrl}/v1/credits`,
        { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ model }) },
        { role: "inference", agentId: machine.agentId },
      );
    } catch (error) {
      if (error instanceof PaymentRefusedError) throw new BridgeError(402, error.code, error.message);
      throw new BridgeError(502, "gateway-unreachable", "the gateway did not answer the credit purchase; no other provider is tried");
    }
    if (!paid.response.ok) {
      if (paid.payment) await handle.payer.releaseUnsettled(paid.payment);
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
    async complete(path, body, headers = {}) {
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
      const handle = await deps.getPayer().catch((error: unknown) => {
        throw new BridgeError(503, "wallet", error instanceof Error ? error.message : String(error));
      });

      for (let attempt = 0; attempt < 2; attempt++) {
        const credit = await ensureCredit(model, machine, handle);
        // Proof of possession: a stolen token is useless without the init wallet's signature.
        const packId = creditPackId(credit.token);
        const proof = packId !== null && handle.signMessage ? await handle.signMessage(creditProofMessage(packId, forwarded)) : null;
        const message = await sealInner(machine.hpkePublicKey, {
          v: 1,
          method: "POST",
          path,
          headers: { "x-credit-token": credit.token, ...(proof !== null ? { "x-credit-proof": proof } : {}), ...headers },
          body: forwarded,
        });
        // Cannot happen with the checks above (body ≤ 12 MB, headers bounded); never send what the gateway would refuse.
        if (message.sealed.message.length > AI_SEALED_MAX_BYTES) throw new BridgeError(413, "request-too-large", `the sealed request is larger than ${AI_SEALED_MAX_BYTES} bytes; nothing was sent`);
        await deps.leaks.recordEncrypted(machine, message.plaintext.length);
        let response: Response;
        try {
          response = await deps.fetch(`${deps.gatewayUrl}${SEALED_PATH}`, {
            method: "POST",
            headers: { "content-type": "application/octet-stream" },
            body: message.sealed.message,
          });
        } catch {
          throw new BridgeError(502, "gateway-unreachable", "the gateway did not answer; no other provider is tried");
        }
        if (response.status === 402) {
          // The pack is spent or refused: drop it and buy one more, once.
          await credits.drop(credit.token);
          continue;
        }
        if (response.status === 503) {
          // The kit answers a full machine with Retry-After; every other 503 is a refusal to serve (I2, not admitted).
          if (response.headers.get("retry-after") !== null) throw new BridgeError(503, "gateway-busy", "the gateway is busy with other requests; retry in a few seconds (nothing was paid)");
          throw new BridgeError(503, "gateway-refused", "the gateway refuses to serve: its model provider is not verified now (I2); no other provider is tried");
        }
        if (response.status === 413) throw new BridgeError(413, "request-too-large", "the gateway refused the request as too large; nothing was paid");
        if (response.status !== 200) throw new BridgeError(502, "gateway-error", `the gateway answered HTTP ${response.status}; no other provider is tried`);
        let inner;
        try {
          inner = await openInner(message, new Uint8Array(await response.arrayBuffer()));
        } catch (error) {
          throw new BridgeError(502, "gateway-error", error instanceof Error ? error.message : "the gateway's answer cannot be read");
        }
        if (inner.status >= 400 && (inner.receipt === null || inner.receipt === undefined)) {
          // An error answer is not paid: no receipt, and the pack keeps its request.
          return { status: inner.status, body: inner.body, receipt: { ok: false, reason: "unpaid error answer" } };
        }
        const receipt = await checkReceipt(inner.receipt, { signer: machine.address, role: "inference", payer: handle.address, sent: message, sentBody: forwarded });
        if (receipt.ok) {
          state.receiptsChecked += 1;
          await deps.receipts.append(receipt.signed);
        } else {
          state.receiptProblems += 1;
        }
        await credits.consume(credit.token);
        return { status: inner.status, body: inner.body, receipt };
      }
      throw new BridgeError(402, "credit-refused", "the gateway refused a fresh credit pack; nothing more is paid");
    },
  };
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

