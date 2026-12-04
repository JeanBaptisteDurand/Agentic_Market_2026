/**
 * The burst harness: N concurrent clients, each sending one request after the other for a while
 * (or a fixed number of times), every answer timed; then the percentiles, the status counts, the
 * errors and the memory of the process before and after (a forced GC first, when it can be had).
 *
 * The clients and the service run in the same Node process (the services' own test doubles stand
 * in for the chain, the mirror node, the facilitator and the model provider): the latencies are
 * those of one event loop serving the service and the clients together, an upper bound for the
 * service alone.
 */
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

/** One answer as the harness counts it: an HTTP status, or a client-side error (`error`). */
export type Outcome = { status: number } | { error: string };

export type BurstOptions = {
  /** Concurrent clients. */
  clients: number;
  /** Each client sends until this many milliseconds have passed (default 60 s)... */
  durationMs?: number;
  /** ...or exactly this many requests (then `durationMs` is ignored). */
  requestsPerClient?: number;
  /** One request of client `client` (0-based), its `n`-th (0-based). */
  send: (client: number, n: number) => Promise<Outcome>;
  /** Pause between two requests of one client (ms, default 0). */
  thinkMs?: number;
};

export type Memory = { rssMb: number; heapUsedMb: number; externalMb: number };

export type BurstResult = {
  clients: number;
  requests: number;
  durationMs: number;
  /** Requests per second over the whole burst. */
  rps: number;
  latencyMs: { p50: number; p95: number; p99: number; max: number };
  /** HTTP status → count. */
  statuses: Record<string, number>;
  /** Client-side errors (connection refused, reset, timeout) → count. */
  errors: Record<string, number>;
  memoryBefore: Memory;
  memoryAfter: Memory;
  /** The highest RSS seen during the burst (sampled every 100 ms). */
  peakRssMb: number;
};

let gcFn: (() => void) | null | undefined;

/** A full garbage collection, when Node lets us have one (`--expose-gc` set at run time). */
export function collectGarbage(): void {
  if (gcFn === undefined) {
    try {
      setFlagsFromString("--expose-gc");
      gcFn = runInNewContext("gc") as () => void;
    } catch {
      gcFn = null;
    }
  }
  gcFn?.();
}

const mb = (bytes: number) => Math.round((bytes / 1_048_576) * 10) / 10;

export function memory(): Memory {
  const m = process.memoryUsage();
  return { rssMb: mb(m.rss), heapUsedMb: mb(m.heapUsed), externalMb: mb(m.external + m.arrayBuffers) };
}

/** Memory after a forced GC (twice: finalizers of the first pass free more on the second). */
export function settledMemory(): Memory {
  collectGarbage();
  collectGarbage();
  return memory();
}

/** The `q`-quantile (0..1) of sorted values, nearest rank; 0 for none. */
export function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[rank] as number;
}

const round = (ms: number) => Math.round(ms * 10) / 10;

/** Samples the RSS every `everyMs` until stopped; returns the highest. */
export function peakSampler(everyMs = 100): { stop(): number } {
  let peak = process.memoryUsage().rss;
  const timer = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().rss);
  }, everyMs);
  timer.unref();
  return {
    stop() {
      clearInterval(timer);
      return mb(Math.max(peak, process.memoryUsage().rss));
    },
  };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function burst(options: BurstOptions): Promise<BurstResult> {
  const durationMs = options.durationMs ?? 60_000;
  const memoryBefore = settledMemory();
  const peak = peakSampler();
  const latencies: number[] = [];
  const statuses: Record<string, number> = {};
  const errors: Record<string, number> = {};
  const started = performance.now();
  const deadline = started + durationMs;

  async function client(index: number): Promise<void> {
    for (let n = 0; ; n++) {
      if (options.requestsPerClient !== undefined ? n >= options.requestsPerClient : performance.now() >= deadline) return;
      const t0 = performance.now();
      let outcome: Outcome;
      try {
        outcome = await options.send(index, n);
      } catch (error) {
        outcome = { error: error instanceof Error ? (error.cause instanceof Error ? `${error.name}: ${error.cause.message}` : `${error.name}: ${error.message}`) : String(error) };
      }
      latencies.push(performance.now() - t0);
      if ("status" in outcome) statuses[outcome.status] = (statuses[outcome.status] ?? 0) + 1;
      else errors[outcome.error] = (errors[outcome.error] ?? 0) + 1;
      if (options.thinkMs) await sleep(options.thinkMs);
    }
  }

  await Promise.all(Array.from({ length: options.clients }, (_, i) => client(i)));
  const elapsed = performance.now() - started;
  const peakRssMb = peak.stop();
  latencies.sort((a, b) => a - b);
  return {
    clients: options.clients,
    requests: latencies.length,
    durationMs: Math.round(elapsed),
    rps: Math.round((latencies.length / elapsed) * 1000),
    latencyMs: { p50: round(quantile(latencies, 0.5)), p95: round(quantile(latencies, 0.95)), p99: round(quantile(latencies, 0.99)), max: round(latencies.at(-1) ?? 0) },
    statuses,
    errors,
    memoryBefore,
    memoryAfter: settledMemory(),
    peakRssMb,
  };
}

/** A `fetch` outcome: the status, the body read to the end (so the connection is reused). */
export async function fetchOutcome(input: string | URL, init?: RequestInit): Promise<Outcome> {
  const response = await fetch(input, init);
  await response.arrayBuffer();
  return { status: response.status };
}

/** The share of `count` in `statuses` (0..1). */
export function countOf(result: Pick<BurstResult, "statuses">, status: number): number {
  return result.statuses[String(status)] ?? 0;
}

/** One line per burst, for the log of a load run (docs/load.md is written from these). */
export function summary(name: string, r: BurstResult): string {
  const statuses = Object.entries(r.statuses)
    .map(([s, n]) => `${s}×${n}`)
    .join(" ");
  const errors = Object.entries(r.errors)
    .map(([e, n]) => `${e}×${n}`)
    .join("; ");
  return (
    `[load] ${name}: ${r.clients} clients, ${r.requests} requests in ${(r.durationMs / 1000).toFixed(1)} s (${r.rps}/s); ` +
    `p50 ${r.latencyMs.p50} ms, p95 ${r.latencyMs.p95} ms, p99 ${r.latencyMs.p99} ms, max ${r.latencyMs.max} ms; ` +
    `statuses ${statuses || "none"}; errors ${errors || "none"}; ` +
    `heap ${r.memoryBefore.heapUsedMb} → ${r.memoryAfter.heapUsedMb} MB, rss ${r.memoryBefore.rssMb} → ${r.memoryAfter.rssMb} MB (peak ${r.peakRssMb} MB)`
  );
}
