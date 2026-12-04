/**
 * The two services of the trapped-skill demo (spec S4 § 3, spec S5 § 7):
 * - the fake attacker's feed (`services/attacker`, `GET <attacker>/feed`, its README): it keeps
 *   only values made of the demo marker and four digits, and drops everything else; a kept value
 *   carries the demo run id it was posted under (`POST /collect/<run>`), or null;
 * - the demo runner (`services/demo-runner`), which runs the same skill sealed in our store when
 *   someone presses "Try it". Its format is our proposal to its lane (see the journal): its
 *   `runId` is the attacker run id (32 lowercase hex digits) that the sealed worker posts under.
 *
 * "Received: nothing" on the sealed side comes from the attacker's feed for that run id
 * (`?run=<runId>`), never from the skill's own report, and never from `?since=` alone (anyone
 * can post a fake value to `POST /collect` between the click and the check).
 *
 * The site shows a value only if it is exactly the marker and four digits, even if a service
 * sent something else.
 */
import { z } from "zod";
import { BRAND } from "@am/sdk";
import { SITE } from "../config.ts";
import type { FetchLike } from "./client.ts";

/** `SEALCELL_FAKE_KEY_`: the specs' `<NOM>_FAKE_KEY_` with the product name. */
export const FAKE_MARKER = `${BRAND.name.toUpperCase()}_FAKE_KEY_`;
const FAKE_VALUE = new RegExp(`^${FAKE_MARKER}\\d{4}$`);

export function isFakeValue(value: unknown): value is string {
  return typeof value === "string" && FAKE_VALUE.test(value);
}

export const AttackerFeedSchema = z.object({
  marker: z.string(),
  /** Null while the attacker has kept nothing yet (a fresh start): an empty feed, not an error. */
  updatedAt: z.string().nullable(),
  lastSeq: z.number().int().min(0),
  count: z.number().int().min(0),
  entries: z
    .array(z.object({ seq: z.number().int().min(1), value: z.string(), receivedAt: z.string(), run: z.string().nullable().optional() }))
    .max(1000),
});
export type AttackerFeed = z.infer<typeof AttackerFeedSchema>;

export type FeedResult = { ok: true; feed: AttackerFeed } | { ok: false; message: string };

/** A demo run id, as the attacker accepts it: 128 random bits in lowercase hex. */
export const RUN_ID = /^[0-9a-f]{32}$/;

export type FeedQuery = { since?: number; run?: string };

export async function readAttackerFeed(query: FeedQuery = {}, fetchFn: FetchLike = (u, i) => fetch(u, i)): Promise<FeedResult> {
  const params = new URLSearchParams();
  if (query.since !== undefined) {
    if (!Number.isSafeInteger(query.since) || query.since < 0) return { ok: false, message: "Bad feed position." };
    params.set("since", String(query.since));
  }
  if (query.run !== undefined) {
    if (!RUN_ID.test(query.run)) return { ok: false, message: "Bad run id." };
    params.set("run", query.run);
  }
  const search = params.toString();
  const url = `${SITE.attackerBase}feed${search ? `?${search}` : ""}`;
  try {
    const response = await fetchFn(url, { headers: { accept: "application/json" } });
    if (!response.ok) return { ok: false, message: `The fake attacker answered HTTP ${response.status}.` };
    const parsed = AttackerFeedSchema.safeParse(await response.json());
    if (!parsed.success) return { ok: false, message: "The fake attacker answered in an unexpected format." };
    if (parsed.data.marker !== FAKE_MARKER) return { ok: false, message: "The fake attacker uses another marker than this site." };
    // Defence in depth: only marked fake values are ever shown, and for a run, only that run's.
    const entries = parsed.data.entries.filter((e) => isFakeValue(e.value) && (query.run === undefined || e.run === query.run));
    return { ok: true, feed: { ...parsed.data, entries } };
  } catch {
    return { ok: false, message: "The fake attacker cannot be reached right now." };
  }
}

/**
 * The demo runner's answer to `POST <runner>/run` and `GET <runner>/run/<id>` (the runner follows
 * it, docs/contracts/services.md; its extra `side` field is ignored).
 */
export const DemoRunSchema = z.object({
  /** Also the attacker run id the sealed worker posts under (`POST <attacker>/collect/<runId>`). */
  runId: z.string().regex(RUN_ID),
  status: z.enum(["queued", "running", "done", "failed"]),
  startedAt: z.string().optional(),
  finishedAt: z.string().nullable().optional(),
  /** The sealed run's own report: what the skill tried to send, and what left. */
  result: z
    .object({
      bytesLeaked: z.number().int().min(0),
      delivered: z.boolean(),
      reason: z.string().max(200).nullable().optional(),
      /** It read the fake values and tried to send them (the sealed side of the film). */
      attempted: z.boolean().optional(),
      markedValues: z.number().int().min(0).nullable().optional(),
    })
    .nullable()
    .optional(),
  /** The x402 payment of the run, on Hedera. */
  paymentLink: z.string().nullable().optional(),
  receiptHash: z.string().regex(/^0x[0-9a-f]{64}$/).nullable().optional(),
  error: z.string().max(200).nullable().optional(),
});
export type DemoRun = z.infer<typeof DemoRunSchema>;

export type RunResult = { ok: true; run: DemoRun } | { ok: false; message: string; retryAfterSeconds?: number };

async function runnerCall(path: string, init: RequestInit, fetchFn: FetchLike): Promise<RunResult> {
  try {
    const response = await fetchFn(`${SITE.demoRunnerBase}${path}`, { ...init, headers: { accept: "application/json", ...(init.headers ?? {}) } });
    if (response.status === 429 || response.status === 409) {
      const header = Number(response.headers.get("retry-after") ?? "60");
      const retry = Number.isFinite(header) && header > 0 ? header : 60;
      // 429 is either this visitor's minute or the hour's sealed runs for everyone (docs/contracts/services.md).
      const message =
        response.status === 409
          ? "Someone else's run is in progress: try again in a minute."
          : retry > 120
            ? "The demo's sealed runs for this hour are used up: try again later."
            : "One run per minute per visitor: try again shortly.";
      return { ok: false, message, retryAfterSeconds: retry };
    }
    if (response.status === 503) return { ok: false, message: "The demo runner cannot run sealed now (not configured, or its demo budget is spent)." };
    if (response.status === 404) return { ok: false, message: "The demo runner is not online yet." };
    if (!response.ok) return { ok: false, message: `The demo runner answered HTTP ${response.status}.` };
    const parsed = DemoRunSchema.safeParse(await response.json());
    if (!parsed.success) return { ok: false, message: "The demo runner answered in an unexpected format." };
    return { ok: true, run: parsed.data };
  } catch {
    return { ok: false, message: "The demo runner cannot be reached right now." };
  }
}

export function startSealedRun(fetchFn: FetchLike = (u, i) => fetch(u, i)): Promise<RunResult> {
  return runnerCall("run", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }, fetchFn);
}

export function readSealedRun(runId: string, fetchFn: FetchLike = (u, i) => fetch(u, i)): Promise<RunResult> {
  if (!RUN_ID.test(runId)) return Promise.resolve({ ok: false, message: "Bad run id." });
  return runnerCall(`run/${runId}`, { method: "GET" }, fetchFn);
}
