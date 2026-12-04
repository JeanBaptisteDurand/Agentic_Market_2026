/**
 * The local bridge's HTTP API (spec S3 § 2), served on 127.0.0.1 only:
 * - `GET /v1/models` (OpenAI form; Anthropic form when the client sends `anthropic-version`);
 * - `POST /v1/chat/completions` (OpenAI, with `stream`) and `POST /v1/messages` (Anthropic);
 * - `POST /v1/messages/count_tokens` (Anthropic): an estimate computed here, never sent anywhere
 *   (`countTokens.ts`);
 * - `GET /local/status` (the read-only status JSON of the panel's band) and `GET /local/leaks`.
 *
 * Guards, before any route: the `Host` header must be `127.0.0.1:<port>` or `localhost:<port>`
 * (DNS rebinding), a browser `Origin` must be local, `Sec-Fetch-Site` (when sent) must be `none` or
 * `same-origin`, a POST must have the media type `application/json` (not only in a parameter), the
 * caller must present the local token (`auth.ts`: `authorization: Bearer` or `x-api-key`, compared in
 * constant time with the token read at start; else 401, with only the bridge's proof when a nonce was
 * sent, `client.ts`), and a body is read as a
 * stream under its route's limit: 12 MB for the AI routes (`AI_REQUEST_MAX_BYTES`: a coding agent
 * resends its whole history every turn), 1 MB for every other route; over it, 413 before anything
 * is verified, paid or sealed. No header of the client is forwarded: the inner request carries
 * only the credit token (and, for `/v1/messages`, the Anthropic version and beta flags, 4 KB at
 * most each).
 */
import { AI_REQUEST_MAX_BYTES, BRAND } from "@am/sdk";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { soldModels } from "../config.ts";
import { estimateInputTokens } from "./countTokens.ts";
import { presentedTokens, tokenChecker } from "./auth.ts";
import { BridgeError, MAX_FORWARDED_HEADER_BYTES, type GatewayClient } from "./gateway.ts";
import { BRIDGE_NONCE_HEADER, BRIDGE_PROOF_HEADER, bridgeProof } from "./proof.ts";
import { SSE_HEADERS, anthropicMessageToSse, openAiCompletionToSse } from "./sse.ts";

/** Spec S3 § 2: a request of 1 MB at most, on every route but the AI ones. */
export const MAX_REQUEST_BYTES = 1_000_000;

/** The AI routes: their body may reach `AI_REQUEST_MAX_BYTES` (12 MB), read as a stream. */
export const AI_ROUTES: ReadonlySet<string> = new Set(["/v1/chat/completions", "/v1/messages", "/v1/messages/count_tokens"]);

export type BridgeAppDeps = {
  port: number;
  gateway: GatewayClient;
  /** The status JSON (sdk `BridgeStatus`). */
  status: () => Promise<unknown>;
  /** The leak page (HTML). */
  leaksPage: () => Promise<string>;
  /** The local token, read at start (the 0600 `bridge-token`): required on every route; the key of the bridge's proof. */
  localToken: string;
};

type Flavor = "openai" | "anthropic";

function errorBody(flavor: Flavor, status: number, code: string, message: string): unknown {
  if (flavor === "anthropic") {
    const type = status === 400 ? "invalid_request_error" : status === 401 ? "authentication_error" : status === 402 ? "billing_error" : status === 403 ? "permission_error" : status === 413 ? "request_too_large" : "api_error";
    return { type: "error", error: { type, message: `${BRAND.name} bridge: ${message}` } };
  }
  return { error: { message: `${BRAND.name} bridge: ${message}`, type: code, code } };
}

const flavorOf = (path: string): Flavor => (path.startsWith("/v1/messages") ? "anthropic" : "openai");

function fail(c: Context, status: number, code: string, message: string): Response {
  return c.json(errorBody(flavorOf(c.req.path), status, code, message) as Record<string, unknown>, status as 400);
}

/** True only when the media type (before any parameter) is exactly `application/json`. */
export function isJsonMediaType(contentType: string | undefined): boolean {
  return ((contentType ?? "").split(";")[0] ?? "").trim().toLowerCase() === "application/json";
}

export function createBridgeApp(deps: BridgeAppDeps): Hono {
  const app = new Hono();
  const allowedHosts = new Set([`127.0.0.1:${deps.port}`, `localhost:${deps.port}`]);
  const allowedOrigins = new Set([`http://127.0.0.1:${deps.port}`, `http://localhost:${deps.port}`]);
  const isLocalToken = tokenChecker(deps.localToken);

  // DNS rebinding: a page of another site resolved to 127.0.0.1 still sends its own Host.
  app.use("*", async (c, next) => {
    const host = (c.req.header("host") ?? "").toLowerCase();
    if (!allowedHosts.has(host)) return c.json({ error: { message: `${BRAND.name} bridge: refused host`, type: "forbidden-host", code: "forbidden-host" } }, 403);
    const origin = c.req.header("origin");
    if (origin !== undefined && !allowedOrigins.has(origin.toLowerCase())) return fail(c, 403, "forbidden-origin", "requests from web pages are refused");
    // Only a page of the bridge itself (same-origin) or the person typing the address (none): a page on
    // another localhost port is "same-site" and sends no Origin on a GET (red team H1).
    const site = c.req.header("sec-fetch-site");
    if (site !== undefined && site !== "none" && site !== "same-origin") return fail(c, 403, "forbidden-origin", "requests from other sites are refused");
    // The media type itself, not a parameter: `text/plain;charset=application/json` is a CORS-safelisted
    // type a page may send without preflight (red team L1, docs/security-review.md).
    if (c.req.method === "POST" && !isJsonMediaType(c.req.header("content-type"))) {
      return fail(c, 415, "unsupported-media-type", "send JSON (content-type: application/json)");
    }
    // The local token (red team goal 1): a process that reaches 127.0.0.1 but cannot read the 0600 file
    // gets nothing. The presented value is never echoed. Without it, `/local/status` with a nonce still
    // gets the bridge's proof (HMAC of the nonce), so a launcher can check the port before sending the token.
    if (!isLocalToken(presentedTokens({ authorization: c.req.header("authorization"), "x-api-key": c.req.header("x-api-key") }))) {
      const nonce = c.req.header(BRIDGE_NONCE_HEADER);
      const proof = c.req.method === "GET" && c.req.path === "/local/status" && nonce !== undefined ? bridgeProof(deps.localToken, deps.port, nonce) : null;
      const response = fail(c, 401, "local-token-required", `send the local token (authorization: Bearer, or x-api-key): "${BRAND.name} claude" sends it, and "${BRAND.name} init" writes it into OpenCode's config`);
      response.headers.set("www-authenticate", `Bearer realm="${BRAND.name}-bridge"`);
      response.headers.set("cache-control", "no-store");
      if (proof !== null) response.headers.set(BRIDGE_PROOF_HEADER, proof);
      return response;
    }
    return next();
  });
  const limited = (maxSize: number) => bodyLimit({ maxSize, onError: (c) => fail(c, 413, "request-too-large", `the request is larger than ${maxSize} bytes; nothing was sent or paid`) });
  const aiLimit = limited(AI_REQUEST_MAX_BYTES);
  const otherLimit = limited(MAX_REQUEST_BYTES);
  app.use("*", (c, next) => (c.req.method === "POST" && AI_ROUTES.has(c.req.path) ? aiLimit : otherLimit)(c, next));

  app.get("/v1/models", (c) => {
    const models = soldModels();
    if (c.req.header("anthropic-version") !== undefined) {
      const data = models.map((m) => ({ type: "model", id: m.id, display_name: m.name, created_at: "2026-12-01T00:00:00Z" }));
      return c.json({ data, has_more: false, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null });
    }
    return c.json({ object: "list", data: models.map((m) => ({ id: m.id, object: "model", created: 1_796_083_200, owned_by: BRAND.name, name: m.name })) });
  });

  async function readJson(c: Context): Promise<Record<string, unknown> | Response> {
    let body: unknown;
    try {
      body = JSON.parse(await c.req.text());
    } catch {
      return fail(c, 400, "invalid-json", "the body is not valid JSON");
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) return fail(c, 400, "invalid-request", "the body must be a JSON object");
    const record = body as Record<string, unknown>;
    if (typeof record.model !== "string") return fail(c, 400, "invalid-request", "model is required");
    if (!Array.isArray(record.messages)) return fail(c, 400, "invalid-request", "messages must be an array");
    return record;
  }

  async function relay(c: Context, path: "/v1/chat/completions" | "/v1/messages"): Promise<Response> {
    const body = await readJson(c);
    if (body instanceof Response) return body;
    const wantsStream = body.stream === true;
    const headers: Record<string, string> = {};
    if (path === "/v1/messages") {
      for (const name of ["anthropic-version", "anthropic-beta"]) {
        const value = c.req.header(name);
        if (value === undefined) continue;
        if (Buffer.byteLength(value) > MAX_FORWARDED_HEADER_BYTES) return fail(c, 400, "invalid-request", `the ${name} header is longer than ${MAX_FORWARDED_HEADER_BYTES} bytes`);
        headers[name] = value;
      }
    }
    let result;
    try {
      // the client's own request signal: a client that hangs up cuts the sealed call (nobody pays for it)
      result = await deps.gateway.complete(path, body, headers, c.req.raw.signal);
    } catch (error) {
      if (error instanceof BridgeError) return fail(c, error.status, error.code, error.message);
      return fail(c, 502, "bridge-error", error instanceof Error ? error.message : "unexpected error");
    }
    if (result.status !== 200 || !wantsStream) {
      return c.json(result.body as Record<string, unknown>, result.status as 200);
    }
    const includeUsage = typeof body.stream_options === "object" && body.stream_options !== null && (body.stream_options as Record<string, unknown>).include_usage === true;
    const text = path === "/v1/messages" ? anthropicMessageToSse(result.body) : openAiCompletionToSse(result.body, { includeUsage });
    return new Response(text, { status: 200, headers: SSE_HEADERS });
  }

  app.post("/v1/chat/completions", (c) => relay(c, "/v1/chat/completions"));
  app.post("/v1/messages", (c) => relay(c, "/v1/messages"));
  // An estimate, computed here: the body is never sent to any machine (countTokens.ts).
  app.post("/v1/messages/count_tokens", async (c) => {
    const body = await readJson(c);
    if (body instanceof Response) return body;
    return c.json({ input_tokens: estimateInputTokens(body) }, 200, { "cache-control": "no-store" });
  });

  app.get("/local/status", async (c) => {
    const nonce = c.req.header(BRIDGE_NONCE_HEADER);
    const proof = nonce !== undefined ? bridgeProof(deps.localToken, deps.port, nonce) : null;
    return c.json((await deps.status()) as Record<string, unknown>, 200, { "cache-control": "no-store", ...(proof !== null ? { [BRIDGE_PROOF_HEADER]: proof } : {}) });
  });
  app.get("/local/leaks", async (c) => c.html(await deps.leaksPage(), 200, { "cache-control": "no-store" }));

  app.notFound((c) => fail(c, 404, "not-found", `no route ${c.req.method} ${c.req.path}`));
  app.onError((error, c) => fail(c, 500, "bridge-error", error.message));
  return app;
}
