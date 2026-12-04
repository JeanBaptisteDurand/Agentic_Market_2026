/**
 * Where a load run writes its numbers: one JSON line per measure in `LOAD_RESULTS` (default
 * `<tmp>/am-load-results.jsonl`), and one line on stdout. docs/load.md is written from them.
 */
import { appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const RESULTS_FILE = process.env.LOAD_RESULTS ?? join(tmpdir(), "am-load-results.jsonl");

export function record(name: string, data: unknown, line?: string): void {
  appendFileSync(RESULTS_FILE, `${JSON.stringify({ at: new Date().toISOString(), name, data }, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v))}\n`);
  process.stdout.write(`${line ?? `[load] ${name}: ${JSON.stringify(data, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v))}`}\n`);
}

/** The load tests run only with `LOAD_TESTS=1` (`pnpm --filter @am/load load`). */
export const LOAD = process.env.LOAD_TESTS === "1";

/** Seconds of each burst (`LOAD_BURST_SECONDS`, default 60). */
export const BURST_MS = Number(process.env.LOAD_BURST_SECONDS ?? 60) * 1000;

/** Minutes of the indexer soak (`LOAD_SOAK_MINUTES`, default 30). */
export const SOAK_MINUTES = Number(process.env.LOAD_SOAK_MINUTES ?? 30);
