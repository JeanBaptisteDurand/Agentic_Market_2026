/**
 * The fleet host's HTTP server (docs/contracts/fleet-host-api.md), Node's `http` only.
 *
 * - `GET /attestation`, `GET /health`, `GET /agents/<address>`: in the clear, public data only.
 * - `POST /sealed/v1`: the sealed envelope of COMMON.md. The body is `enc ‖ ciphertext` for the
 *   host's admitted HPKE key (`info` = the sdk default, `aad` = `POST /sealed/v1`); the inner
 *   request is `{ v, method, path, headers, body }`; the answer is sealed for the sender only, with
 *   the inner response `{ v, status, headers, body, receipt: null }`. Outer errors are for the
 *   envelope only: 400 (cannot open, malformed), 413 (too large).
 *
 * The service logs sizes, codes and durations only: never a request's content.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { openRequest } from "@am/sdk";
import { HOST_API_VERSION, InnerRequestSchema, SEALED_AAD, SEALED_PATH, type HostErrorBody, type InnerResponse } from "./api.ts";
import { HostError, type FleetHost } from "./host/fleetHost.ts";
import type { HostKit } from "./kit.ts";

export type FleetHostServerOptions = {
  host: FleetHost;
  kit: HostKit;
  /** Largest accepted body; default 64 KB. */
  maxBodyBytes?: number;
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

  return createServer((req, res) => {
    const started = Date.now();
    const url = new URL(req.url ?? "/", "http://host");
    const path = url.pathname;
    const done = (status: number, route: string) => log("request", { route, status, ms: Date.now() - started });
    void (async () => {
      if (req.method === "GET" && path === "/health") {
        const slots = host.slots();
        sendJson(res, 200, { v: HOST_API_VERSION, ok: true, role: "fleet-host", agents: slots.used, slots: slots.max, version: kit.version ?? null });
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
        const sealed = await opened.sealResponse(new TextEncoder().encode(JSON.stringify(inner)));
        res.writeHead(200, { "content-type": "application/octet-stream", "cache-control": "no-store" });
        res.end(sealed);
        return done(200, `sealed:${inner.status}`);
      }
      sendJson(res, 404, errorBody("bad-request", "no such route"));
      return done(404, "unknown");
    })().catch(() => {
      if (!res.headersSent) sendJson(res, 500, errorBody("internal", "the host failed to answer"));
      else res.end();
    });
  });
}
