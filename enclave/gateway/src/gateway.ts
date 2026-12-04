/**
 * The private inference gateway, role `inference` (spec S2 § 2), on top of the enclave kit.
 *
 * In the clear (no secret, no content): `GET /v1/models`, `GET /model-attestation`,
 * `POST /v1/credits` (x402), and the kit's `GET /attestation`, `GET /health`,
 * `GET /.well-known/agent-registration.json`.
 * Sealed (`POST /sealed/v1`, inner paths): `/v1/chat/completions` (OpenAI format) and `/v1/messages`
 * (Anthropic format), paid by a credit token or one x402 payment per call.
 *
 * For every paid call: the provider must be verified now (else 503 and nothing forwarded, I2); the
 * request goes to RedPill on the pinned channel; RedPill's receipt is verified; the machine signs
 * its receipt (with `gpuCheckHash` = the hash of its model attestation) and writes one ledger line
 * (hash only). The model's cost is counted and declared off chain each day.
 *
 * Size: the sealed AI routes take a coding agent's whole history (`GATEWAY_MACHINE_LIMITS`: 12 MB
 * of body, read as a stream, outer 413 above it before anything is paid). A body over 1 MB is a
 * "large call": it waits in its own small pool (`GATEWAY_LARGE_CALLS`, the gateway's front door),
 * so slow large uploads never lock out the calls of 1 MB or less. The price stays **per call**,
 * whatever the size (docs/contracts/enclave-api.md, "Request size").
 */
import { Hono } from "hono";
import { AI_SEALED_MAX_BYTES, formatUsdc, HEDERA_TESTNET_EXTERNAL } from "@am/sdk";
import { MAX_INNER_BODY_BYTES, MAX_SEALED_BYTES, readBodyLimited, SEALED_PATH, signDocument, type CostMeter, type InnerRequest, type InnerResult, type Logger, type Machine, type Price, type SealedRoute } from "@am/enclave-kit";
import { CREDIT_PROOF_HEADER, CREDIT_TOKEN_HEADER, type CreditBook } from "./credits.ts";
import { gpuCheckHash, modelAttestationFields, signedModelAttestation } from "./modelAttestation.ts";
import { DEFAULT_MODEL_ID, findModel, GATEWAY_MODELS, upstreamCostMicroUsd, type GatewayModel } from "./models.ts";
import { ACI_VERIFIER, type ProviderGuard } from "./provider.ts";
import { callUpstream, type UpstreamKind } from "./upstream.ts";

/** `POST /v1/credits` carries `{ "model": "…" }`: 4 KB is plenty. */
export const CREDITS_MAX_BYTES = 4096;

/**
 * The gateway machine's settings of the kit (`MachineConfig`), set by `main.ts`:
 * - `maxSealedBytes`: `AI_SEALED_MAX_BYTES` (12 MB of AI body + 64 KiB of wrapping), the only
 *   sealed routes being the AI ones; the clear routes keep their own small limits (`/v1/credits` 4 KB);
 * - no global `maxConcurrentSealed` in the kit: calls of 1 MB or less are bounded as before 4/12
 *   (per payer only); the large ones by `GATEWAY_LARGE_CALLS` below;
 * - the body's least pace stays the kit's default (10 s, then 256 KiB/s: a 12 MB body may take 56 s).
 */
export const GATEWAY_MACHINE_LIMITS = { maxSealedBytes: AI_SEALED_MAX_BYTES } as const;

/**
 * Large calls: a sealed body over `MAX_SEALED_BYTES` (1 MB plus 16 KiB, the limit every call had
 * before 4/12), or of no declared size (chunked).
 * - `maxConcurrent`: large calls held at once (read, opened, served) by the front door; the next
 *   gets an outer 503 (`Retry-After: 5`) before its body is read. A 12 MB call holds about 60 MB of
 *   the gateway while it waits for the model (COMPUTED, docs/contracts/enclave-api.md "Request
 *   size"): 12 of them stay near 720 MB of the tdx.small's 2 GB. Senders who trickle large bodies
 *   (at the least pace) can fill this pool, never the calls of 1 MB or less.
 * - `maxPerPayer`: large calls one payer has served at once (inner 429 beyond, not charged), so one
 *   payer holds a third of the pool at most while the model answers (up to 120 s).
 */
export const GATEWAY_LARGE_CALLS = { maxConcurrent: 12, maxPerPayer: 4 } as const;

/** What the gateway serves: its machine's app behind the large calls' pool (`main.ts` serves `fetch`). */
export type GatewayFrontDoor = {
  fetch: (request: Request, env?: unknown) => Response | Promise<Response>;
  /** Large sealed calls held now. */
  largeHeld(): number;
};

/** A sealed body that is not declared at 1 MB or less (and not declared past the limit: the kit answers 413 at once). */
function isLargeSealed(request: Request, maxSealedBytes: number): boolean {
  const declared = request.headers.get("content-length");
  if (declared === null || !/^[0-9]{1,16}$/.test(declared)) return true;
  const size = Number(declared);
  return size > MAX_SEALED_BYTES && size <= maxSealedBytes;
}

function createFrontDoor(machine: Machine, log: Logger, limits: { maxConcurrent: number }): GatewayFrontDoor {
  let held = 0;
  // Hono routes the front door as it routes the machine's app (same paths, same decoding).
  const front = new Hono();
  front.post(SEALED_PATH, async (c) => {
    const request = c.req.raw;
    if (!isLargeSealed(request, machine.maxSealedBytes)) return machine.app.fetch(request, c.env);
    if (held >= limits.maxConcurrent) {
      log.info("sealed.refused", { status: 503, reason: "busy (large calls)" });
      return json(503, { error: "this machine is busy: try again shortly" }, { "retry-after": "5" });
    }
    held++;
    try {
      return await machine.app.fetch(request, c.env);
    } finally {
      held--;
    }
  });
  front.all("*", (c) => machine.app.fetch(c.req.raw, c.env));
  return { fetch: (request, env) => front.fetch(request, env as object | undefined), largeHeld: () => held };
}

export type GatewayOptions = {
  machine: Machine;
  guard: ProviderGuard;
  credits: CreditBook;
  upstream: { baseURL: string; apiKey: string };
  costs: CostMeter;
  log: Logger;
  /** Verify RedPill's receipt before answering (`sync`, default) or right after (`async`). */
  receiptAudit?: "sync" | "async";
};

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** An error body in the format of the route (OpenAI or Anthropic). */
function errorBody(kind: UpstreamKind, status: number, message: string): unknown {
  return kind === "openai"
    ? { error: { message, type: status >= 500 ? "gateway_error" : "invalid_request_error", code: status } }
    : { type: "error", error: { type: status >= 500 ? "api_error" : "invalid_request_error", message } };
}

const usdc = (amount: bigint) => formatUsdc(amount, { minFractionDigits: 2 });

function modelsList() {
  return {
    object: "list",
    data: GATEWAY_MODELS.map((m) => ({
      id: m.id,
      object: "model",
      type: "model",
      display_name: m.label,
      owned_by: "redpill",
      default: m.id === DEFAULT_MODEL_ID,
      pricing: { currency: "USDC", asset: HEDERA_TESTNET_EXTERNAL.usdc.tokenId, pack: { requests: m.packRequests, price: usdc(m.packPrice) }, perCall: usdc(m.perCallPrice) },
    })),
    has_more: false,
  };
}

function aiDiscovery(kind: UpstreamKind, model: GatewayModel) {
  const path = kind === "openai" ? "/v1/chat/completions" : "/v1/messages";
  const body = kind === "openai" ? { model: model.id, messages: [{ role: "user", content: "Hello" }] } : { model: model.id, max_tokens: 1024, messages: [{ role: "user", content: "Hello" }] };
  return {
    input: { v: 1, method: "POST", path, headers: {}, body },
    inputSchema: {
      type: "object",
      description: "The inner request, sealed with HPKE to the machine's key admitted on Hedera (see GET /attestation); POST the sealed bytes as application/octet-stream.",
      properties: { v: { const: 1 }, method: { const: "POST" }, path: { enum: ["/v1/chat/completions", "/v1/messages"] }, headers: { type: "object" }, body: { type: "object" } },
      required: ["v", "method", "path", "body"],
    },
    output: { v: 1, status: 200, body: { object: "chat.completion" }, receipt: { signer: "0x…" } },
  };
}

/** Installs the gateway's routes on its machine; returns the front door to serve. */
export function installGateway(options: GatewayOptions & { largeCalls?: { maxConcurrent: number; maxPerPayer: number } }): GatewayFrontDoor {
  const { machine, guard, credits, log } = options;
  const largeCalls = options.largeCalls ?? GATEWAY_LARGE_CALLS;
  const audit = options.receiptAudit ?? "sync";
  if (machine.maxSealedBytes < GATEWAY_MACHINE_LIMITS.maxSealedBytes) {
    // A machine built without GATEWAY_MACHINE_LIMITS refuses long coding sessions (413 over its limit).
    log.warn("gateway.sealed.limit.small", { maxSealedBytes: machine.maxSealedBytes, expected: GATEWAY_MACHINE_LIMITS.maxSealedBytes });
  }

  machine.app.get("/v1/models", (c) => c.json(modelsList()));

  machine.app.get("/model-attestation", async (c) => {
    const model = findModel(c.req.query("model"));
    if (!model) return json(400, { error: "unknown model" });
    const ensured = await guard.ensure();
    if (!ensured.ok) {
      // Signed too: the machine itself says its provider is not verified now.
      return json(503, await signDocument({ v: 1, provider: "redpill", model: model.id, ok: false, reason: ensured.reason, verifier: ACI_VERIFIER }, machine.keys.account));
    }
    return c.json(await signedModelAttestation(ensured.session.check, model.id, machine.keys.account));
  });

  machine.app.post("/v1/credits", async (c) => {
    const raw = await readBodyLimited(c.req.raw, CREDITS_MAX_BYTES);
    if (raw === null) return json(413, { error: "request too large" });
    const text = new TextDecoder().decode(raw);
    let body: unknown = {};
    try {
      body = text.trim() === "" ? {} : JSON.parse(text);
    } catch {
      return json(400, { error: "the body must be JSON: { \"model\": \"…\" }" });
    }
    const model = findModel(typeof body === "object" && body !== null ? (body as { model?: unknown }).model : undefined);
    if (!model) return json(400, { error: `unknown model; this gateway sells: ${GATEWAY_MODELS.map((m) => m.id).join(", ")}` });
    const price: Price = {
      amount: model.packPrice,
      resource: machine.resourceUrl("/v1/credits"),
      description: `A pack of ${model.packRequests} ${model.label} requests on a sealed gateway (${usdc(model.packPrice)} USDC)`,
      discovery: {
        input: { model: model.id },
        inputSchema: { type: "object", properties: { model: { enum: GATEWAY_MODELS.map((m) => m.id) } } },
        output: { token: "<base64url>.<signature>", requests: model.packRequests, model: model.id, payer: "0x…", expiresAt: "2026-12-11T00:00:00Z" },
      },
    };
    return machine.paidClear(c, price, {
      available: async () => {
        const ensured = await guard.ensure();
        return ensured.ok ? { ok: true } : { ok: false, reason: ensured.reason };
      },
      run: async () => ({ ok: true, value: null }),
      finish: async (_value, paid) => {
        const purchase = await credits.issue({ payer: paid.payer, model: model.id, requests: model.packRequests, perRequest: model.perCallPrice, purchaseTx: paid.txId });
        log.info("credits.sold", { model: model.id, requests: model.packRequests });
        return json(200, purchase);
      },
    });
  });

  // Large calls being served, per payer (both AI routes).
  const largeByPayer = new Map<string, number>();
  machine.sealedRoute("/v1/chat/completions", aiRoute("openai", options, audit, largeByPayer, largeCalls.maxPerPayer));
  machine.sealedRoute("/v1/messages", aiRoute("anthropic", options, audit, largeByPayer, largeCalls.maxPerPayer));
  return createFrontDoor(machine, log, largeCalls);
}

function bodyOf(request: InnerRequest): Record<string, unknown> | null {
  const body = request.body;
  return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
}

function aiRoute(kind: UpstreamKind, options: GatewayOptions, audit: "sync" | "async", largeByPayer: Map<string, number>, maxLargePerPayer: number): SealedRoute {
  const { machine, guard, credits, costs, log, upstream } = options;
  return {
    price(request): Price | InnerResult {
      if (request.method !== "POST") return { status: 405, body: errorBody(kind, 405, "use POST") };
      const body = bodyOf(request);
      if (!body) return { status: 400, body: errorBody(kind, 400, "the body must be a JSON object") };
      const model = findModel(body["model"]);
      if (!model) return { status: 400, body: errorBody(kind, 400, `unknown model; this gateway sells: ${GATEWAY_MODELS.map((m) => m.id).join(", ")}`) };
      return {
        amount: model.perCallPrice,
        resource: machine.resourceUrl("/sealed/v1"),
        description: `One ${model.label} request (${kind === "openai" ? "OpenAI" : "Anthropic"} format), sealed; ${usdc(model.perCallPrice)} USDC`,
        mimeType: "application/octet-stream",
        discovery: aiDiscovery(kind, model),
      };
    },
    async available() {
      const ensured = await guard.ensure();
      return ensured.ok ? { ok: true } : { ok: false, reason: ensured.reason };
    },
    async prepaid(request) {
      const token = request.headers[CREDIT_TOKEN_HEADER];
      if (token === undefined) return null;
      const model = findModel(bodyOf(request)?.["model"]);
      if (!model) return { refused: "unknown model" };
      return credits.use(token, { model: model.id, body: request.body, proof: request.headers[CREDIT_PROOF_HEADER] });
    },
    async handle(request, context) {
      const body = bodyOf(request)!;
      // A large call (JSON body over 1 MB): at most `maxLargePerPayer` of one payer served at once.
      const payer = context.payer?.evmAddress ?? null;
      if (payer === null || JSON.stringify(body).length <= MAX_INNER_BODY_BYTES) return serve(request, body, context.signal);
      const current = largeByPayer.get(payer) ?? 0;
      if (current >= maxLargePerPayer) {
        log.info("sealed.refused", { status: 429, reason: "large calls per payer" });
        return { status: 429, headers: { "retry-after": "5" }, body: errorBody(kind, 429, `at most ${maxLargePerPayer} requests over 1 MB at once per payer; nothing was charged`) };
      }
      largeByPayer.set(payer, current + 1);
      try {
        return await serve(request, body, context.signal);
      } finally {
        const left = (largeByPayer.get(payer) ?? 1) - 1;
        if (left <= 0) largeByPayer.delete(payer);
        else largeByPayer.set(payer, left);
      }
    },
  };

  async function serve(request: InnerRequest, body: Record<string, unknown>, signal: AbortSignal): Promise<InnerResult> {
    const model = findModel(body["model"])!;
    // I2: verified now, or nothing is forwarded.
    const ensured = await guard.ensure();
    if (!ensured.ok) return { status: 503, body: errorBody(kind, 503, ensured.reason) };
    const session = ensured.session;
    const fields = modelAttestationFields(session.check, model.id);
    const result = await callUpstream({ session, baseURL: upstream.baseURL, apiKey: upstream.apiKey, kind, body, model, forwardHeaders: request.headers, signal });
    if (!result.ok) {
      log.info("upstream.refused", { status: result.status });
      return { status: result.status, body: errorBody(kind, result.status, result.message) };
    }
    costs.add("redpill", upstreamCostMicroUsd(model, result.usage));
    if (result.receiptId === null) {
      guard.invalidate("the provider answered without a receipt");
      return { status: 502, body: errorBody(kind, 502, "the model provider gave no receipt; nothing was charged") };
    }
    if (audit === "sync") {
      const checked = await session.verifyReceipt(result.receiptId).catch(() => ({ ok: false, detail: "the provider's receipt could not be fetched" }));
      if (!checked.ok) {
        guard.invalidate("a provider receipt did not verify");
        return { status: 502, body: errorBody(kind, 502, "the model provider's receipt did not verify; nothing was charged") };
      }
    } else {
      const receiptId = result.receiptId;
      void session
        .verifyReceipt(receiptId)
        .then((checked) => {
          if (!checked.ok) guard.invalidate("a provider receipt did not verify");
        })
        .catch(() => guard.invalidate("the provider's receipt could not be fetched"));
    }
    return { status: 200, body: result.body, gpuCheckHash: gpuCheckHash(fields) };
  }
}
