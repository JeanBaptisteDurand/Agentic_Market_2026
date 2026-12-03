/**
 * The site's client of our indexer. Every answer is checked against its schema: the fleet
 * routes against the `@am/sdk` schemas the panel uses (docs/contracts/fleet-api.md), the others
 * against `@am/api/schemas`. An answer that does not fit is an error, never shown half-read.
 */
import { AgentDetailSchema, FleetResponseSchema, TemplatesResponseSchema, type AgentDetail, type FleetResponse, type TemplatesResponse } from "@am/sdk";
import {
  ApiErrorSchema,
  HealthSchema,
  LedgerResponseSchema,
  MachinesResponseSchema,
  OwnersResponseSchema,
  RevenueResponseSchema,
  SkillDetailSchema,
  SkillsResponseSchema,
  type Health,
  type LedgerResponse,
  type MachinesResponse,
  type OwnersResponse,
  type RevenueResponse,
  type SkillDetail,
  type SkillsResponse,
} from "@am/api/schemas";
import type { z } from "zod";

/**
 * - `ok`: the data;
 * - `not-deployed`: our contracts are not on Hedera yet (`missing` says which);
 * - `pending`: the indexer is starting, or cannot read the mirror node right now;
 * - `not-found`: no such skill or agent;
 * - `failed`: the indexer cannot be reached, or answered something unexpected.
 */
export type Loaded<T> =
  | { kind: "ok"; data: T }
  | { kind: "not-deployed"; message: string; missing: string[] }
  | { kind: "pending"; message: string }
  | { kind: "not-found"; message: string }
  | { kind: "failed"; message: string };

export type LedgerQuery = { agent?: string; kind?: string; limit?: number };

export type ApiClient = {
  /** True for the example data of demo mode. */
  readonly demo: boolean;
  health(): Promise<Loaded<Health>>;
  machines(): Promise<Loaded<MachinesResponse>>;
  skills(): Promise<Loaded<SkillsResponse>>;
  skill(id: string): Promise<Loaded<SkillDetail>>;
  ledger(query?: LedgerQuery): Promise<Loaded<LedgerResponse>>;
  revenue(): Promise<Loaded<RevenueResponse>>;
  fleet(owner: string): Promise<Loaded<FleetResponse>>;
  agent(name: string, owner: string): Promise<Loaded<AgentDetail>>;
  templates(): Promise<Loaded<TemplatesResponse>>;
  owners(): Promise<Loaded<OwnersResponse>>;
};

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function createApiClient(options: { baseUrl: string; fetch?: FetchLike; timeoutMs?: number }): ApiClient {
  const base = options.baseUrl.replace(/\/+$/, "");
  const fetchFn: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const timeoutMs = options.timeoutMs ?? 15_000;

  async function get<S extends z.ZodType>(path: string, schema: S): Promise<Loaded<z.output<S>>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    let text: string;
    try {
      response = await fetchFn(`${base}${path}`, { headers: { accept: "application/json" }, signal: controller.signal });
      text = await response.text();
    } catch {
      return { kind: "failed", message: "Our indexer cannot be reached right now." };
    } finally {
      clearTimeout(timer);
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return { kind: "failed", message: `Our indexer answered HTTP ${response.status} without JSON.` };
    }
    if (response.ok) {
      const parsed = schema.safeParse(json);
      if (parsed.success) return { kind: "ok", data: parsed.data };
      return { kind: "failed", message: "Our indexer answered in an unexpected format: nothing is shown rather than half of it." };
    }
    const error = ApiErrorSchema.safeParse(json);
    if (!error.success) return { kind: "failed", message: `Our indexer answered HTTP ${response.status}.` };
    switch (error.data.error) {
      case "not-deployed":
        return { kind: "not-deployed", message: error.data.message, missing: error.data.missing ?? [] };
      case "warming-up":
      case "unavailable":
      case "deployment-invalid":
        return { kind: "pending", message: error.data.message };
      case "not-found":
        return { kind: "not-found", message: error.data.message };
      case "bad-request":
        return { kind: "failed", message: error.data.message };
    }
  }

  const q = (params: Record<string, string | number | undefined>): string => {
    const search = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) search.set(k, String(v));
    const s = search.toString();
    return s ? `?${s}` : "";
  };

  return {
    demo: false,
    health: () => get("/api/health", HealthSchema),
    machines: () => get("/api/machines", MachinesResponseSchema),
    skills: () => get("/api/skills", SkillsResponseSchema),
    skill: (id) => get(`/api/skills/${encodeURIComponent(id)}`, SkillDetailSchema),
    ledger: (query = {}) => get(`/api/ledger${q({ agent: query.agent, kind: query.kind, limit: query.limit })}`, LedgerResponseSchema),
    revenue: () => get("/api/revenue", RevenueResponseSchema),
    fleet: (owner) => get(`/api/fleet${q({ owner })}`, FleetResponseSchema),
    agent: (name, owner) => get(`/api/agents/${encodeURIComponent(name)}${q({ owner })}`, AgentDetailSchema),
    templates: () => get("/api/templates", TemplatesResponseSchema),
    owners: () => get("/api/owners", OwnersResponseSchema),
  };
}
