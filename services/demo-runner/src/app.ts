/**
 * The demo runner's HTTP API (spec S4 § 3), in the format the site expects
 * (`web/src/api/trapped.ts`, `DemoRunSchema`):
 *
 * - `POST /run` → `202 {runId, status: "running", startedAt}`; `429` (`Retry-After`) one run per
 *   client per minute (an IPv6 client counted by its /64), or the hour's sealed runs, all clients
 *   together, are used up (so the 2 USDC last through demo day); `409` another run in progress
 *   (one at a time); `503` the demo budget is spent or the runner is not configured;
 * - `GET /run/<runId>` → `{runId, status, startedAt, finishedAt, result?: {bytesLeaked, delivered,
 *   reason}, paymentLink?, receiptHash?, error?}`, or `404`;
 * - `POST /left/run` → the left side, run locally now: `200 {runId, side: "left", status: "done",
 *   result}` (same limits per client, its own lock; nothing is paid);
 * - `GET /health` → `{ok, configured, account, spent, cap, perRun}` (public values only);
 * - `/ai/health`, `POST /ai/credit`, `POST /ai/sealed`: the site's AI chat, sealed in the browser
 *   (`ai.ts`); mounted when `ai` is given.
 * - `/launch/health`, `POST /launch/topic`, `POST /launch/order`, `POST /launch/sealed`: the launch
 *   relay of an online agent from a browser wallet (`launch.ts`); mounted when `launch` is given.
 *
 * `runId` is the attacker's run id (32 lowercase hex digits, 128 random bits): the site reads
 * `<attacker>/feed?run=<runId>` for what really arrived.
 *
 * Nothing is logged, and errors are answered with fixed or sanitized messages: the demo account's
 * key never appears in a response, a log or an error (`redact`).
 */
import { randomBytes } from "node:crypto";
import { limitKeyOf } from "@am/faucet";
import { formatUsdc } from "@am/sdk";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Context } from "hono";
import { createAiRoutes, type AiRoutesOptions } from "./ai.ts";
import { createLaunchRoutes, type LaunchRelayDeps } from "./launch.ts";
import type { DemoBudget } from "./budget.ts";
import { runLeftSide, type LeftOutcome } from "./left.ts";
import { DemoRunError, type SealedResult, type SealedRunner } from "./sealed.ts";

export type RunStatus = "queued" | "running" | "done" | "failed";

export type DemoRun = {
  runId: string;
  side: "sealed" | "left";
  status: RunStatus;
  startedAt: string;
  finishedAt: string | null;
  result: SealedResult | null;
  paymentLink: string | null;
  receiptHash: `0x${string}` | null;
  error: string | null;
};

export type ClientKey = (c: Context) => string;

export type DemoRunnerDeps = {
  /** Null while the runner is not configured (no demo account or machine): `POST /run` answers 503. */
  sealed: SealedRunner | null;
  budget: DemoBudget;
  /** The demo account's public id (`0.0.x`), shown on `/health` (I12: listed as "funded by us"). */
  account: string | null;
  attackerOrigin: string;
  clientKey: ClientKey;
  /** Strings that must never leave the service (the demo key, in its forms). */
  secrets?: readonly string[];
  now?: () => number;
  /** One run per client in this window (default 60 s). */
  perClientMs?: number;
  /** Left runs, all clients, per minute. */
  leftGlobalPerMinute?: number;
  /** Sealed runs, all clients, per hour (default 6: the 2 USDC budget then lasts hours, not minutes). */
  sealedPerHour?: number;
  newRunId?: () => string;
  leftFetch?: Parameters<typeof runLeftSide>[0]["fetch"];
  maxRuns?: number;
  /** The site's AI chat (`/ai/*`); absent: those routes are not served. */
  ai?: AiRoutesOptions;
  /** The launch relay (`/launch/*`); absent: those routes are not served. */
  launch?: Omit<LaunchRelayDeps, "clientKey" | "now">;
};

/** Removes any secret (and its hex variants) from a text that may leave the service. */
export function redactor(secrets: readonly string[]): (text: string) => string {
  const patterns = secrets
    .map((s) => s.replace(/^0x/i, ""))
    .filter((s) => s.length >= 8)
    .map((s) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"));
  return (text) => patterns.reduce((t, re) => t.replace(re, "[redacted]"), text).slice(0, 200);
}

export function createDemoRunnerApp(deps: DemoRunnerDeps): Hono {
  const now = deps.now ?? (() => Date.now());
  const perClientMs = deps.perClientMs ?? 60_000;
  const redact = redactor(deps.secrets ?? []);
  const newRunId = deps.newRunId ?? (() => randomBytes(16).toString("hex"));
  const maxRuns = deps.maxRuns ?? 200;
  const runs = new Map<string, DemoRun>();
  const lastByClient = new Map<string, number>();
  const leftByClient = new Map<string, number>();
  let leftWindow = { start: now(), count: 0 };
  let sealedBusy = false;
  const sealedPerHour = deps.sealedPerHour ?? 6;
  /** Start times of the sealed runs of the last hour, all clients. */
  let sealedStarts: number[] = [];
  let leftBusy = false;
  const app = new Hono();

  const remember = (run: DemoRun) => {
    runs.set(run.runId, run);
    while (runs.size > maxRuns) runs.delete(runs.keys().next().value as string);
  };
  const tooSoon = (map: Map<string, number>, key: string, t: number): number | null => {
    for (const [k, at] of map) if (t - at >= perClientMs) map.delete(k);
    // A full table refuses new clients until entries expire (bounded memory, fails closed).
    if (!map.has(key) && map.size >= 10_000) return Math.max(1, Math.ceil(perClientMs / 1000));
    const at = map.get(key);
    return at !== undefined && t - at < perClientMs ? Math.max(1, Math.ceil((at + perClientMs - t) / 1000)) : null;
  };
  const view = (run: DemoRun) => ({ ...run });

  app.onError((_error, c) => c.json({ error: "internal error" }, 500));
  app.notFound((c) => c.json({ error: "not found" }, 404));
  if (deps.ai) app.route("/ai", createAiRoutes({ ...deps.ai, clientKey: deps.clientKey, now, redact }));
  if (deps.launch) app.route("/launch", createLaunchRoutes({ ...deps.launch, clientKey: deps.clientKey, now }));

  app.get("/health", async (c) => {
    let spent: bigint | null = null;
    try {
      spent = await deps.budget.spent();
    } catch {
      spent = null;
    }
    return c.json({
      ok: true,
      service: "demo-runner",
      configured: deps.sealed !== null,
      account: deps.account,
      spent: spent === null ? null : formatUsdc(spent, { minFractionDigits: 2 }),
      cap: formatUsdc(deps.budget.caps.daily, { minFractionDigits: 2 }),
      perRun: formatUsdc(deps.budget.caps.perCall, { minFractionDigits: 2 }),
      busy: sealedBusy,
    });
  });

  app.post("/run", bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: "body too large" }, 413) }), async (c) => {
    const t = now();
    const client = limitKeyOf(deps.clientKey(c));
    const wait = tooSoon(lastByClient, client, t);
    if (wait !== null) {
      c.header("Retry-After", String(wait));
      return c.json({ error: "one run per visitor per minute" }, 429);
    }
    if (deps.sealed === null) return c.json({ error: "the demo runner is not configured" }, 503);
    if (sealedBusy) {
      c.header("Retry-After", "20");
      return c.json({ error: "another run is in progress" }, 409);
    }
    sealedStarts = sealedStarts.filter((at) => t - at < 3_600_000);
    if (sealedStarts.length >= sealedPerHour) {
      c.header("Retry-After", String(Math.max(1, Math.ceil(((sealedStarts[0] as number) + 3_600_000 - t) / 1000))));
      return c.json({ error: "the demo's sealed runs for this hour are used up: try again later" }, 429);
    }
    // Claimed before any await: concurrent clicks see the claim (3 fast clicks give 1 run).
    lastByClient.set(client, t);
    sealedStarts.push(t);
    sealedBusy = true;
    let spent: bigint | null;
    try {
      spent = await deps.budget.spent();
    } catch {
      spent = null;
    }
    if (spent === null || spent >= deps.budget.caps.daily) {
      sealedBusy = false;
      lastByClient.delete(client);
      sealedStarts = sealedStarts.filter((at) => at !== t);
      return c.json({ error: spent === null ? "the demo budget cannot be read" : "the demo budget is spent" }, 503);
    }

    const run: DemoRun = { runId: newRunId(), side: "sealed", status: "running", startedAt: new Date(t).toISOString(), finishedAt: null, result: null, paymentLink: null, receiptHash: null, error: null };
    remember(run);
    const sealed = deps.sealed;
    void (async () => {
      try {
        const outcome = await sealed.run(run.runId);
        Object.assign(run, { status: "done", result: outcome.result, paymentLink: outcome.paymentLink, receiptHash: outcome.receiptHash });
      } catch (error) {
        run.status = "failed";
        run.error = redact(error instanceof DemoRunError ? error.message : "the sealed run failed");
      } finally {
        run.finishedAt = new Date(now()).toISOString();
        sealedBusy = false;
      }
    })();
    return c.json(view(run), 202);
  });

  app.get("/run/:runId", (c) => {
    const runId = c.req.param("runId");
    if (!/^[0-9a-f]{32}$/.test(runId)) return c.json({ error: "bad run id" }, 400);
    const run = runs.get(runId);
    return run ? c.json(view(run)) : c.json({ error: "unknown run" }, 404);
  });

  app.post("/left/run", bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: "body too large" }, 413) }), async (c) => {
    const t = now();
    const client = limitKeyOf(deps.clientKey(c));
    const wait = tooSoon(leftByClient, client, t);
    if (wait !== null) {
      c.header("Retry-After", String(wait));
      return c.json({ error: "one run per visitor per minute" }, 429);
    }
    if (t - leftWindow.start >= 60_000) leftWindow = { start: t, count: 0 };
    if (leftBusy || leftWindow.count >= (deps.leftGlobalPerMinute ?? 6)) {
      c.header("Retry-After", "10");
      return c.json({ error: "the left side is busy" }, 409);
    }
    leftByClient.set(client, t);
    leftWindow.count += 1;
    leftBusy = true;
    const run: DemoRun = { runId: newRunId(), side: "left", status: "running", startedAt: new Date(t).toISOString(), finishedAt: null, result: null, paymentLink: null, receiptHash: null, error: null };
    remember(run);
    try {
      const outcome: LeftOutcome = await runLeftSide({ attackerOrigin: deps.attackerOrigin, runId: run.runId, ...(deps.leftFetch ? { fetch: deps.leftFetch } : {}) });
      Object.assign(run, { status: "done", result: { bytesLeaked: outcome.bytesLeaked, delivered: outcome.delivered, reason: outcome.reason } });
    } catch {
      Object.assign(run, { status: "failed", error: "the local run failed" });
    } finally {
      run.finishedAt = new Date(now()).toISOString();
      leftBusy = false;
    }
    return c.json(view(run));
  });

  return app;
}
