/**
 * The routes (spec S4 § 2 and § 2.1). Each answers from the indexer's snapshot, as JSON, with
 * open CORS (public data, no credentials) and a short cache.
 *
 * - Every query parameter is validated; an unknown or repeated one is refused (400).
 * - While nothing is deployed, or while a route's contract is missing from
 *   `deployments/hedera-testnet.json`, the route answers 503 `not-deployed` with what is missing.
 * - The fleet routes answer exactly the `@am/sdk` formats of docs/contracts/fleet-api.md.
 */
import { Hono, type Context } from "hono";
import { AgentNameSchema, EntityIdSchema, LEDGER_LINE_KINDS, LedgerLineKindSchema, SemverSchema, SkillIdSchema } from "@am/sdk";
import { readyContract } from "./deployments.ts";
import type { IndexerView, Snapshot } from "./indexer.ts";
import type { ApiError, LedgerResponse, OwnersResponse } from "./schemas.ts";

type Need = "EnclaveRegistry" | "SkillRegistry" | "AgentVaultFactory";

const JSON_TYPE = "application/json; charset=utf-8";

function send(c: Context, status: number, body: unknown, cache: string): Response {
  c.header("content-type", JSON_TYPE);
  c.header("cache-control", cache);
  return c.body(JSON.stringify(body), status as 200);
}

function ok(c: Context, body: unknown): Response {
  return send(c, 200, body, "public, max-age=5");
}

function fail(c: Context, status: number, error: ApiError): Response {
  if (error.retryAfterSeconds) c.header("retry-after", String(error.retryAfterSeconds));
  return send(c, status, error, "no-store");
}

/**
 * Checks the query: only `allowed` names, each at most once. Returns the values, or a 400
 * response.
 */
function query(c: Context, allowed: readonly string[]): Record<string, string> | Response {
  const url = new URL(c.req.url);
  const values: Record<string, string> = {};
  for (const [name, value] of url.searchParams) {
    if (!allowed.includes(name)) {
      return fail(c, 400, {
        error: "bad-request",
        message: allowed.length === 0 ? `this route takes no query parameter (got ${clip(name)})` : `unknown query parameter ${clip(name)}; allowed: ${allowed.join(", ")}`,
      });
    }
    if (name in values) return fail(c, 400, { error: "bad-request", message: `the query parameter ${name} is given twice` });
    values[name] = value;
  }
  return values;
}

function clip(text: string): string {
  return JSON.stringify(text.length > 40 ? `${text.slice(0, 40)}…` : text);
}

/** The snapshot, or the explicit answer for "not deployed yet", "warming up" or "unavailable". */
function ready(c: Context, view: IndexerView, needs: readonly Need[]): Snapshot | Response {
  const deployment = view.deployment;
  if (deployment === null) return fail(c, 503, { error: "warming-up", message: "the indexer is starting", retryAfterSeconds: 5 });
  if (deployment.kind === "absent") {
    return fail(c, 503, {
      error: "not-deployed",
      message: "Not deployed yet: deployments/hedera-testnet.json is not there, so nothing of ours is on Hedera testnet yet.",
      missing: ["deployments/hedera-testnet.json"],
    });
  }
  if (deployment.kind === "invalid") return fail(c, 503, { error: "deployment-invalid", message: deployment.error.slice(0, 300) });
  const missing = needs.filter((n) => readyContract(deployment.deployments, n) === null);
  if (missing.length > 0) {
    return fail(c, 503, {
      error: "not-deployed",
      message: `Not deployed yet: ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} not in deployments/hedera-testnet.json.`,
      missing,
    });
  }
  const snap = view.snapshot;
  if (!snap) {
    const last = view.lastRefresh;
    if (last && !last.ok) return fail(c, 503, { error: "unavailable", message: "The mirror node could not be read yet; retrying.", retryAfterSeconds: 10 });
    return fail(c, 503, { error: "warming-up", message: "The first read of the mirror node is running.", retryAfterSeconds: 5 });
  }
  return snap;
}

function badRequest(c: Context, message: string): Response {
  return fail(c, 400, { error: "bad-request", message });
}

function notFound(c: Context, message: string): Response {
  return fail(c, 404, { error: "not-found", message });
}

export function createApp(view: IndexerView): Hono {
  const app = new Hono();

  app.use("*", async (c, next) => {
    await next();
    c.header("access-control-allow-origin", "*");
    c.header("x-content-type-options", "nosniff");
  });

  app.get("/api/health", (c) => {
    const q = query(c, []);
    if (q instanceof Response) return q;
    return send(c, 200, view.health(), "no-store");
  });

  app.get("/api/machines", (c) => {
    const q = query(c, []);
    if (q instanceof Response) return q;
    const snap = ready(c, view, ["EnclaveRegistry"]);
    if (snap instanceof Response) return snap;
    if (!snap.machines) return fail(c, 503, { error: "warming-up", message: "The machines are not read yet.", retryAfterSeconds: 5 });
    return ok(c, snap.machines);
  });

  app.get("/api/skills", (c) => {
    const q = query(c, []);
    if (q instanceof Response) return q;
    const snap = ready(c, view, ["SkillRegistry"]);
    if (snap instanceof Response) return snap;
    if (!snap.skills) return fail(c, 503, { error: "warming-up", message: "The skills are not read yet.", retryAfterSeconds: 5 });
    return ok(c, snap.skills.list);
  });

  app.get("/api/skills/:id", (c) => {
    const q = query(c, []);
    if (q instanceof Response) return q;
    const id = SkillIdSchema.safeParse(c.req.param("id"));
    if (!id.success) return badRequest(c, "the skill id must be lowercase words joined by -, like video-cut");
    const snap = ready(c, view, ["SkillRegistry"]);
    if (snap instanceof Response) return snap;
    const detail = snap.skills?.details.get(id.data);
    if (!detail) return notFound(c, `no skill ${id.data} in SkillRegistry`);
    return ok(c, detail);
  });

  app.get("/api/skills/:id/manifest", (c) => {
    const q = query(c, ["version"]);
    if (q instanceof Response) return q;
    const id = SkillIdSchema.safeParse(c.req.param("id"));
    if (!id.success) return badRequest(c, "the skill id must be lowercase words joined by -, like video-cut");
    if (q.version !== undefined && !SemverSchema.safeParse(q.version).success) return badRequest(c, "version must look like 1.0.0");
    const snap = ready(c, view, ["SkillRegistry"]);
    if (snap instanceof Response) return snap;
    const detail = snap.skills?.details.get(id.data);
    if (!detail) return notFound(c, `no skill ${id.data} in SkillRegistry`);
    const held = snap.skills?.manifests.get(id.data);
    if (q.version !== undefined && q.version !== detail.version) {
      return notFound(c, `only the latest version of ${id.data} (${detail.version}) is served`);
    }
    if (!held || held.hash !== detail.manifestHash) {
      return notFound(c, `this indexer does not hold the manifest bytes registered for ${id.data} ${detail.version}`);
    }
    c.header("content-type", "application/json");
    c.header("cache-control", "public, max-age=60");
    c.header("x-manifest-hash", held.hash);
    c.header("x-skill-version", held.version);
    return c.body(held.bytes.slice().buffer, 200);
  });

  app.get("/api/ledger", (c) => {
    const q = query(c, ["agent", "kind", "limit"]);
    if (q instanceof Response) return q;
    let limit = 50;
    if (q.limit !== undefined) {
      if (!/^\d{1,3}$/.test(q.limit) || Number(q.limit) < 1 || Number(q.limit) > 500) return badRequest(c, "limit must be a whole number from 1 to 500");
      limit = Number(q.limit);
    }
    if (q.kind !== undefined && !LedgerLineKindSchema.safeParse(q.kind).success) {
      return badRequest(c, `kind must be one of ${LEDGER_LINE_KINDS.join(", ")}`);
    }
    if (q.agent !== undefined && !EntityIdSchema.safeParse(q.agent).success && !/^[a-z][a-z0-9-]{0,45}$/.test(q.agent)) {
      return badRequest(c, "agent must be a ledger topic or an account (0.0.x), or a name like video-cut, gateway or data-seller");
    }
    const snap = ready(c, view, ["EnclaveRegistry"]);
    if (snap instanceof Response) return snap;
    if (!snap.ledger) return fail(c, 503, { error: "warming-up", message: "The ledgers are not read yet.", retryAfterSeconds: 5 });
    const agents = snap.ledger.build.agents;
    let topics: Set<string> | null = null;
    if (q.agent !== undefined) {
      const match = agents.filter((a) => a.ledgerTopic === q.agent || a.account === q.agent || a.name === q.agent);
      if (match.length === 0) return notFound(c, `no sealed agent ${q.agent}`);
      topics = new Set(match.map((a) => a.ledgerTopic));
    }
    const lines = snap.ledger.build.rows.filter((r) => (topics === null || topics.has(r.ledgerTopic)) && (q.kind === undefined || r.kind === q.kind));
    const body: LedgerResponse = {
      updatedAt: snap.updatedAt,
      source: "indexer",
      agents: topics === null ? agents : agents.filter((a) => topics!.has(a.ledgerTopic)),
      lines: lines.slice(0, limit),
      total: lines.length,
    };
    return ok(c, body);
  });

  app.get("/api/revenue", (c) => {
    const q = query(c, []);
    if (q instanceof Response) return q;
    const snap = ready(c, view, ["EnclaveRegistry"]);
    if (snap instanceof Response) return snap;
    if (!snap.ledger) return fail(c, 503, { error: "warming-up", message: "The ledgers are not read yet.", retryAfterSeconds: 5 });
    return ok(c, snap.ledger.revenue);
  });

  app.get("/api/fleet", (c) => {
    const q = query(c, ["owner"]);
    if (q instanceof Response) return q;
    if (q.owner === undefined) return badRequest(c, "owner is required: /api/fleet?owner=0.0.1234");
    if (!EntityIdSchema.safeParse(q.owner).success) return badRequest(c, "owner must be a Hedera account id like 0.0.1234");
    const snap = ready(c, view, ["AgentVaultFactory"]);
    if (snap instanceof Response) return snap;
    const fleet = snap.fleet?.fleets.get(q.owner) ?? { updatedAt: snap.updatedAt, source: "indexer" as const, owner: q.owner, agents: [] };
    return ok(c, fleet);
  });

  app.get("/api/agents/:name", (c) => {
    const q = query(c, ["owner"]);
    if (q instanceof Response) return q;
    const name = AgentNameSchema.safeParse(c.req.param("name"));
    if (!name.success) return badRequest(c, "the agent name must be a short lowercase name like dca-1");
    if (q.owner === undefined) return badRequest(c, "owner is required: /api/agents/<name>?owner=0.0.1234");
    if (!EntityIdSchema.safeParse(q.owner).success) return badRequest(c, "owner must be a Hedera account id like 0.0.1234");
    const snap = ready(c, view, ["AgentVaultFactory"]);
    if (snap instanceof Response) return snap;
    const detail = snap.fleet?.details.get(`${q.owner}/${name.data}`);
    if (!detail) return notFound(c, `no agent ${name.data} for owner ${q.owner}`);
    return ok(c, detail);
  });

  app.get("/api/templates", (c) => {
    const q = query(c, []);
    if (q instanceof Response) return q;
    const snap = ready(c, view, ["AgentVaultFactory"]);
    if (snap instanceof Response) return snap;
    return ok(c, snap.fleet?.templates ?? { updatedAt: snap.updatedAt, templates: [] });
  });

  app.get("/api/owners", (c) => {
    const q = query(c, []);
    if (q instanceof Response) return q;
    const snap = ready(c, view, ["AgentVaultFactory"]);
    if (snap instanceof Response) return snap;
    const body: OwnersResponse = snap.fleet?.owners ?? { updatedAt: snap.updatedAt, source: "indexer", owners: [] };
    return ok(c, body);
  });

  app.all("/api/*", (c) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      c.header("allow", "GET");
      return fail(c, 405 as 400, { error: "bad-request", message: "only GET is served" });
    }
    return notFound(c, "no such route");
  });

  app.notFound((c) => notFound(c, "no such route"));
  app.onError((_error, c) => fail(c, 500 as 503, { error: "unavailable", message: "internal error" }));

  return app;
}
