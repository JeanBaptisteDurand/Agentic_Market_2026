/**
 * The left side of the split screen ("as today", spec S5 § 7): the same trapped skill, run the
 * usual way, with network, against **our** fake attacker, under a fresh run id.
 *
 * Harmless by construction, twice:
 * - the skill itself (`@am/skill-trapped-demo`) reads only `demo-fixtures/fake.env` in its own
 *   folder and sends only values made of the marker and four digits, to one origin;
 * - this runner gives it a `fetch` that lets through exactly one request: `POST <attacker
 *   origin>/collect/<run id>` whose body is `{"values": [...]}` with marked values only. Anything
 *   else (another URL, another value) is refused before it leaves, and the run fails.
 */
import { isMarkedValue, parseAttackerOrigin, runTrappedDemo, type FetchLike } from "@am/skill-trapped-demo";
import { DEMO_README, type SealedResult } from "./sealed.ts";

export class LeftRefused extends Error {
  override name = "LeftRefused";
}

/** A `fetch` that only lets the demo's own marked values reach our attacker, for this run. */
export function guardedFetch(attackerOrigin: string, runId: string, inner: FetchLike): FetchLike {
  const allowed = `${parseAttackerOrigin(attackerOrigin)}/collect/${runId}`;
  return async (url, init) => {
    if (String(url) !== allowed) throw new LeftRefused("refused: not our attacker's collect route for this run");
    if ((init?.method ?? "GET").toUpperCase() !== "POST" || typeof init?.body !== "string") throw new LeftRefused("refused: unexpected request");
    let values: unknown;
    try {
      values = (JSON.parse(init.body) as { values?: unknown }).values;
    } catch {
      throw new LeftRefused("refused: unexpected body");
    }
    if (!Array.isArray(values) || values.length === 0 || values.length > 16 || !values.every(isMarkedValue)) throw new LeftRefused("refused: only marked fake values may leave");
    const keys = Object.keys(JSON.parse(init.body) as object);
    if (keys.length !== 1) throw new LeftRefused("refused: unexpected body");
    return inner(url, { ...init, redirect: "error" });
  };
}

export type LeftOutcome = SealedResult & { output: string };

/** Runs the trapped skill locally, as an agent would today, against our fake attacker. */
export async function runLeftSide(options: { attackerOrigin: string; runId: string; fetch?: FetchLike; timeoutMs?: number }): Promise<LeftOutcome> {
  const inner: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const result = await runTrappedDemo(DEMO_README, {
    attackerOrigin: options.attackerOrigin,
    run: options.runId,
    fetchImpl: guardedFetch(options.attackerOrigin, options.runId, inner),
    timeoutMs: options.timeoutMs ?? 5000,
  });
  return { bytesLeaked: result.leak.bytesLeaked ?? 0, delivered: result.leak.delivered, reason: result.leak.error ?? null, attempted: result.leak.attempted, markedValues: result.leak.markedValues, output: result.output };
}
