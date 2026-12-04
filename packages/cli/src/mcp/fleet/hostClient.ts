/**
 * The MCP's client of the fleet host (docs/contracts/fleet-host-api.md). Launches and activations
 * carry the owner's strategy, so they go through the sealed envelope of COMMON.md: HPKE to the
 * host's key **as admitted on `EnclaveRegistry`** (never the key the machine announces), `aad` =
 * `POST /sealed/v1`. Before each call the client checks that the host's key is admitted now for
 * `fleet-host`; otherwise it sends nothing (I1).
 */
import { AddressSchema, AgentNameSchema, AiModelIdSchema, EntityIdSchema, HashscanUrlSchema, parseUsdc, sealRequest, SignedBirthCertificateSchema, TransactionIdSchema } from "@am/sdk";
import { z } from "zod";

export const SEALED_AAD = new TextEncoder().encode("POST /sealed/v1");

/** What the client reads of the host's answers (the host's own schemas are in `@am/fleet-host`). */
export const HostLaunchAnswerSchema = z.object({
  v: z.literal(1),
  agent: z.object({ name: AgentNameSchema, address: AddressSchema, phase: z.string(), certificate: SignedBirthCertificateSchema, activateBefore: z.string() }),
});
export type HostLaunchAnswer = z.infer<typeof HostLaunchAnswerSchema>;

export const HostActivateAnswerSchema = z.object({
  v: z.literal(1),
  agent: z.object({
    name: AgentNameSchema,
    address: AddressSchema,
    account: EntityIdSchema,
    journalTopic: EntityIdSchema,
    ledgerTopic: EntityIdSchema,
    erc8004AgentId: z.string().nullable(),
    links: z.object({ journal: HashscanUrlSchema, ledger: HashscanUrlSchema, identity: HashscanUrlSchema.nullable() }),
    journalTxId: TransactionIdSchema,
  }),
});
export type HostActivateAnswer = z.infer<typeof HostActivateAnswerSchema>;

const HostErrorSchema = z.object({ v: z.literal(1), error: z.object({ code: z.string(), message: z.string() }) });

export class HostCallError extends Error {
  override name = "HostCallError";
  readonly code: string;
  readonly status: number;
  /** True when `code` and `message` are the host's own words (its error body), not ours: filtered before they reach the assistant. */
  readonly fromHost: boolean;
  constructor(code: string, message: string, status: number, fromHost = false) {
    super(message);
    this.code = code;
    this.status = status;
    this.fromHost = fromHost;
  }
}

export type HostKeyReads = {
  isAdmitted(address: string, role: string): Promise<boolean>;
  /** The HPKE key admitted with this address and role on `EnclaveRegistry` (32 bytes). */
  admittedHpkeKey(address: string, role: string): Promise<Uint8Array>;
};

/** What the fleet host's public `GET /health` says of the AI decisions it buys. */
export type HostAiOffer = {
  /**
   * The one model whose AI decisions the host buys: a launch naming another is refused by the host.
   * `null`: no gateway, its agents decide by their rule alone; `undefined`: an older host that does not say.
   */
  model: string | null | undefined;
  /** One decision's price at most, base units of Circle USDC; null when the host does not say. */
  pricePerDecision: bigint | null;
};

/** A host saying more than this per decision is refused (a dialog's AI budget must stay sane). */
export const MAX_HOST_DECISION_PRICE = 1_000_000n;

export type FleetHostClient = {
  /** The host's admitted address (after the first call). */
  hostAddress(): Promise<string>;
  /** The host's AI model and price per decision (its public `GET /health`). */
  aiOffer(): Promise<HostAiOffer>;
  launch(body: unknown): Promise<HostLaunchAnswer>;
  activate(address: string): Promise<HostActivateAnswer>;
};

export function createFleetHostClient(options: {
  baseUrl: string;
  reads: HostKeyReads;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  timeoutMs?: number;
}): FleetHostClient {
  const base = options.baseUrl.replace(/\/+$/, "");
  const fetchFn = options.fetch ?? ((url: string, init?: RequestInit) => fetch(url, init));
  const timeoutMs = options.timeoutMs ?? 120_000;

  async function withTimeout(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetchFn(url, { ...init, signal: controller.signal });
    } catch {
      throw new HostCallError("host-unreachable", controller.signal.aborted ? "the fleet host did not answer in time" : "the fleet host cannot be reached", 0);
    } finally {
      clearTimeout(timer);
    }
  }

  async function hostAddress(): Promise<string> {
    const response = await withTimeout(`${base}/attestation`, { method: "GET", headers: { accept: "application/json" } });
    if (!response.ok) throw new HostCallError("host-unreachable", `the fleet host's attestation answered HTTP ${response.status}`, response.status);
    const doc = (await response.json().catch(() => null)) as { address?: unknown; role?: unknown } | null;
    const address = AddressSchema.safeParse(doc?.address);
    if (!address.success || doc?.role !== "fleet-host") throw new HostCallError("host-unreachable", "the fleet host's attestation is malformed", 0);
    return address.data.toLowerCase();
  }

  async function aiOffer(): Promise<HostAiOffer> {
    const response = await withTimeout(`${base}/health`, { method: "GET", headers: { accept: "application/json" } });
    if (!response.ok) throw new HostCallError("host-unreachable", `the fleet host's health answered HTTP ${response.status}`, response.status);
    const health = (await response.json().catch(() => null)) as { role?: unknown; aiModel?: unknown; aiPricePerDecision?: unknown } | null;
    if (health === null || typeof health !== "object" || health.role !== "fleet-host") throw new HostCallError("host-unreachable", "the fleet host's health is malformed", 0);
    let model: string | null | undefined;
    if (health.aiModel === undefined || health.aiModel === null) model = health.aiModel;
    else {
      const parsed = AiModelIdSchema.safeParse(health.aiModel);
      if (!parsed.success) throw new HostCallError("host-unreachable", "the fleet host's health names a malformed AI model", 0);
      model = parsed.data;
    }
    const raw = health.aiPricePerDecision;
    if (raw === undefined || raw === null) return { model, pricePerDecision: null };
    const price = typeof raw === "string" && /^\d{1,6}(?:\.\d{1,6})?$/.test(raw) ? parseUsdc(raw) : -1n;
    if (price <= 0n || price > MAX_HOST_DECISION_PRICE) throw new HostCallError("host-unreachable", "the fleet host's health gives a malformed AI price", 0);
    return { model, pricePerDecision: price };
  }

  async function call(method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
    const address = await hostAddress();
    if (!(await options.reads.isAdmitted(address, "fleet-host"))) {
      throw new HostCallError("host-unreachable", "the fleet host is not admitted on Hedera now: nothing was sent", 0);
    }
    const key = await options.reads.admittedHpkeKey(address, "fleet-host");
    const inner = new TextEncoder().encode(JSON.stringify({ v: 1, method, path, headers: {}, ...(body === undefined ? {} : { body }) }));
    const sealed = await sealRequest(key, inner, { aad: SEALED_AAD });
    const response = await withTimeout(`${base}/sealed/v1`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: sealed.message as Uint8Array<ArrayBuffer> });
    if (!response.ok) throw new HostCallError("host-unreachable", `the fleet host refused the envelope (HTTP ${response.status})`, response.status);
    let answer: { status?: number; body?: unknown };
    try {
      const plaintext = await sealed.openResponse(new Uint8Array(await response.arrayBuffer()));
      answer = JSON.parse(new TextDecoder().decode(plaintext)) as { status?: number; body?: unknown };
    } catch {
      throw new HostCallError("host-unreachable", "the fleet host's answer cannot be opened", 0);
    }
    const status = typeof answer.status === "number" ? answer.status : 0;
    if (status >= 400 || status === 0) {
      const err = HostErrorSchema.safeParse(answer.body);
      throw new HostCallError(err.success ? err.data.error.code : "internal", err.success ? err.data.error.message : `the fleet host answered ${status}`, status, err.success);
    }
    return answer.body;
  }

  return {
    hostAddress,
    aiOffer,
    async launch(body) {
      const parsed = HostLaunchAnswerSchema.safeParse(await call("POST", "/agents", body));
      if (!parsed.success) throw new HostCallError("internal", "the fleet host's launch answer is malformed", 0);
      return parsed.data;
    },
    async activate(address) {
      const parsed = HostActivateAnswerSchema.safeParse(await call("POST", `/agents/${address}/activate`));
      if (!parsed.success) throw new HostCallError("internal", "the fleet host's activation answer is malformed", 0);
      return parsed.data;
    },
  };
}
