/**
 * The fleet host's HTTP server (docs/contracts/fleet-host-api.md), Node's `http` only.
 *
 * - `GET /attestation`, `GET /health` (with the host's `aiModel`), `GET /agents/<address>`: in the
 *   clear, public data only.
 * - `POST /sealed/v1`: the sealed envelope of COMMON.md. The body is `enc ‖ ciphertext` for the
 *   host's admitted HPKE key (`info` = the sdk default, `aad` = `POST /sealed/v1`); the inner
 *   request is `{ v, method, path, headers, body }`; the answer is sealed for the sender only, with
 *   the inner response `{ v, status, headers, body, receipt: null }`. Outer errors are for the
 *   envelope only: 400 (cannot open, malformed), 413 (too large).
 *
 * The service logs sizes, codes and durations only: never a request's content.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { formatUsdc, openRequest } from "@am/sdk";
import { HOST_API_VERSION, InnerRequestSchema, SEALED_AAD, SEALED_PATH, type HostErrorBody, type InnerResponse } from "./api.ts";
import { HostError, type FleetHost } from "./host/fleetHost.ts";
import type { HostKit } from "./kit.ts";

export type FleetHostServerOptions = {
  host: FleetHost;
  kit: HostKit;
  /** Largest accepted body; default 64 KB. */
  maxBodyBytes?: number;
  /**
   * The kit's replay guard (`ReplayGuard` of `@am/enclave-kit`): a sealed message answered once is
   * refused with 400 (a replayed launch or activation would act twice). None: no replay check.
   */
  replays?: { reserve(message: Uint8Array): { commit(): void; release(): void } | null } | null;
  /** The kit machine's app (`machine.app.fetch`), for the kit's clear routes listed in `KIT_ROUTES`. */
  fallback?: ((request: Request) => Response | Promise<Response>) | null;
  log?: (event: string, fields?: Record<string, string | number | boolean | null>) => void;
};

class TooLarge extends Error {}

async function readBody(req: IncomingMessage, max: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of req) {
    const bytes = chunk instanceof Uint8Array ? chunk : new TextEncoder().encode(String(chunk));
    size += bytes.length;
    if (size > max) throw new TooLarge();
    chunks.push(bytes);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(text);
}

const errorBody = (code: HostErrorBody["error"]["code"], message: string): HostErrorBody => ({ v: HOST_API_VERSION, error: { code, message: message.slice(0, 300) } });

/** The kit's clear routes the host passes on to the kit's app (`fallback`); nothing else is passed. */
export const KIT_ROUTES: ReadonlyArray<{ method: "GET" | "POST"; path: string }> = [
  { method: "POST", path: "/attestation/renew" },
  { method: "GET", path: "/.well-known/agent-registration.json" },
];

async function passToKit(res: ServerResponse, fallback: (request: Request) => Response | Promise<Response>, method: string, path: string): Promise<number> {
  // No body and no client header goes through: these routes need none.
  const answer = await fallback(new Request(`http://fleet-host${path}`, { method }));
  const headers: Record<string, string> = { "cache-control": "no-store" };
  for (const name of ["content-type", "retry-after"]) {
    const value = answer.headers.get(name);
    if (value !== null) headers[name] = value;
  }
  res.writeHead(answer.status, headers);
  res.end(Buffer.from(await answer.arrayBuffer()));
  return answer.status;
}

const ADDRESS_PATH = /^\/agents\/(0x[0-9a-fA-F]{40})$/;
const ACTIVATE_PATH = /^\/agents\/(0x[0-9a-fA-F]{40})\/activate$/;

/** Runs one inner request (sealed or not) against the host. */
export async function handleInner(host: FleetHost, method: string, path: string, body: unknown): Promise<{ status: number; body: unknown }> {
  try {
    if (method === "POST" && path === "/agents") return { status: 201, body: await host.launch(body) };
    const activate = ACTIVATE_PATH.exec(path);
    if (method === "POST" && activate) return { status: 200, body: await host.activate(activate[1]!) };
    const agent = ADDRESS_PATH.exec(path);
    if (method === "GET" && agent) return { status: 200, body: host.status(agent[1]!) };
    return { status: 404, body: errorBody("bad-request", `no route ${method} ${path}`) };
  } catch (e) {
    if (e instanceof HostError) return { status: e.status, body: errorBody(e.code, e.message) };
    return { status: 500, body: errorBody("internal", "the host failed to answer") };
  }
}

export function createFleetHostServer(options: FleetHostServerOptions): Server {
  const { host, kit } = options;
  const max = options.maxBodyBytes ?? 64 * 1024;
  const log = options.log ?? (() => undefined);
  const replays = options.replays ?? null;
  const fallback = options.fallback ?? null;

  return createServer((req, res) => {
    const started = Date.now();
    const url = new URL(req.url ?? "/", "http://host");
    const path = url.pathname;
    const done = (status: number, route: string) => log("request", { route, status, ms: Date.now() - started });
    void (async () => {
      if (req.method === "GET" && path === "/health") {
        const slots = host.slots();
        // ?owner=0.0.x: whether that owner may launch now (the slots, its cap), so the browser refuses before
        // any wallet transaction (review of PR #130). Public: the owner's live agents are public on Hedera.
        const ownerParam = url.searchParams.get("owner");
        const owner = ownerParam !== null && /^0\.0\.\d{1,12}$/.test(ownerParam) ? { account: ownerParam, ...host.room(ownerParam) } : null;
        // aiModel: the one model whose decisions this host buys (a launch naming another is refused), so the
        // MCP drafts it before any vault exists; null = no gateway, the agents decide by their rule alone.
        // aiPricePerDecision: one decision at most (USDC, "0.05"), so the MCP prices the AI cap for that model.
        const price = host.aiPricePerDecision();
        sendJson(res, 200, {
          v: HOST_API_VERSION,
          ok: true,
          role: "fleet-host",
          agents: slots.used,
          slots: slots.max,
          free: slots.free,
          open: slots.open,
          ...(owner !== null ? { owner } : {}),
          version: kit.version ?? null,
          aiModel: host.aiModel(),
          aiPricePerDecision: price === null ? null : formatUsdc(price, { minFractionDigits: 2 }),
        });
        return done(200, "health");
      }
      if (req.method === "GET" && path === "/attestation") {
        try {
          sendJson(res, 200, await kit.attestation.document());
          return done(200, "attestation");
        } catch {
          sendJson(res, 503, errorBody("internal", "the attestation is not ready"));
          return done(503, "attestation");
        }
      }
      if (req.method === "GET" && ADDRESS_PATH.test(path)) {
        const result = await handleInner(host, "GET", path, undefined);
        sendJson(res, result.status, result.body);
        return done(result.status, "agent-status");
      }
      if (req.method === "POST" && path === SEALED_PATH) {
        let body: Uint8Array;
        try {
          body = await readBody(req, max);
        } catch (e) {
          sendJson(res, e instanceof TooLarge ? 413 : 400, errorBody("bad-request", e instanceof TooLarge ? "body too large" : "cannot read the body"));
          return done(e instanceof TooLarge ? 413 : 400, "sealed");
        }
        let opened;
        try {
          opened = await openRequest(kit.hpke, body, { aad: SEALED_AAD });
        } catch {
          sendJson(res, 400, errorBody("bad-request", "cannot open the sealed request"));
          return done(400, "sealed");
        }
        // A message answered once is never served again (a replayed launch would act twice).
        const ticket = replays === null ? null : replays.reserve(body);
        if (replays !== null && ticket === null) {
          sendJson(res, 400, errorBody("bad-request", "this sealed request was already served"));
          return done(400, "sealed-replay");
        }
        let inner: InnerResponse;
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(opened.plaintext));
        } catch {
          parsedJson = undefined;
        }
        const request = InnerRequestSchema.safeParse(parsedJson);
        if (!request.success) {
          inner = { v: HOST_API_VERSION, status: 400, headers: { "content-type": "application/json" }, body: errorBody("bad-request", "malformed inner request"), receipt: null };
        } else {
          const result = await handleInner(host, request.data.method, request.data.path, request.data.body);
          inner = { v: HOST_API_VERSION, status: result.status, headers: { "content-type": "application/json" }, body: result.body, receipt: null };
        }
        let sealed: Uint8Array;
        try {
          sealed = await opened.sealResponse(new TextEncoder().encode(JSON.stringify(inner)));
        } catch (e) {
          ticket?.release();
          throw e;
        }
        ticket?.commit();
        res.writeHead(200, { "content-type": "application/octet-stream", "cache-control": "no-store" });
        res.end(sealed);
        return done(200, `sealed:${inner.status}`);
      }
      if (fallback !== null && KIT_ROUTES.some((r) => r.method === req.method && r.path === path)) {
        return done(await passToKit(res, fallback, req.method ?? "GET", path), `kit:${path}`);
      }
      sendJson(res, 404, errorBody("bad-request", "no such route"));
      return done(404, "unknown");
    })().catch(() => {
      if (!res.headersSent) sendJson(res, 500, errorBody("internal", "the host failed to answer"));
      else res.end();
    });
  });
}
