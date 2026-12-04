/**
 * What the rehearsal saw, step by step: written to `ops/rehearsal/out/results.json` (git-ignored),
 * the raw material of docs/rehearsal.md. Only public data: ids, addresses, hashes, statuses, gas.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { OUT_DIR, RESULTS_FILE } from "./env.ts";

export type StepResult = {
  flow: string;
  step: string;
  ok: boolean;
  /** Hedera transaction ids (dash form) or EVM hashes. */
  txs?: string[];
  /** What was read back (mirror node, eth_call), short. */
  readback?: string;
  detail?: string;
  gas?: string;
  /** How long the step took, in milliseconds (`step` only): the demo's moments are timed from it. */
  ms?: number;
  at: string;
};

/** The local development keys of the tool: never written in a result, even inside an error text. */
const secrets: string[] = [];
export function hideInResults(values: readonly string[]): void {
  for (const v of values) {
    const bare = v.replace(/^0x/i, "").toLowerCase();
    if (bare.length >= 32) secrets.push(bare);
  }
}
export function scrubText(text: string): string {
  return scrub(text) as string;
}
function scrub(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  let out = text;
  for (const s of secrets) out = out.replace(new RegExp(s, "gi"), "<local dev key>");
  return out;
}

export function loadResults(): StepResult[] {
  if (!existsSync(RESULTS_FILE)) return [];
  return JSON.parse(readFileSync(RESULTS_FILE, "utf8")) as StepResult[];
}

/** Appends one step and prints it (one line, public data only). */
export function record(result: Omit<StepResult, "at">): StepResult {
  mkdirSync(OUT_DIR, { recursive: true });
  const all = loadResults();
  const full: StepResult = { ...result, at: new Date().toISOString() };
  if (full.detail !== undefined) full.detail = scrub(full.detail) as string;
  if (full.readback !== undefined) full.readback = scrub(full.readback) as string;
  all.push(full);
  writeFileSync(RESULTS_FILE, `${JSON.stringify(all, null, 2)}\n`);
  const txs = result.txs?.length ? ` [${result.txs.join(", ")}]` : "";
  process.stdout.write(`${full.ok ? "ok  " : "FAIL"} ${full.flow} / ${full.step}${txs}${full.readback ? ` -> ${full.readback}` : ""}${full.detail ? ` (${full.detail})` : ""}\n`);
  return full;
}

/** Runs one step, recording a failure with its reason instead of stopping the whole run. */
export async function step<T>(flow: string, name: string, run: () => Promise<{ value: T; txs?: string[]; readback?: string; detail?: string; gas?: string }>): Promise<T | null> {
  const started = Date.now();
  try {
    const r = await run();
    record({ flow, step: name, ok: true, ms: Date.now() - started, ...(r.txs ? { txs: r.txs } : {}), ...(r.readback ? { readback: r.readback } : {}), ...(r.detail ? { detail: r.detail } : {}), ...(r.gas ? { gas: r.gas } : {}) });
    return r.value;
  } catch (error) {
    const base = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    // a child process (our scripts): what it printed is the reason
    const io = error as { stdout?: unknown; stderr?: unknown };
    const printed = [io.stdout, io.stderr].filter((x): x is string => typeof x === "string" && x.trim() !== "").join(" | ");
    // the end of what it printed holds the reason (forge prints its traces first)
    const flat = printed.replace(/\s+/g, " ");
    const text = printed ? `${base.split("\n")[0]?.slice(0, 120)} :: ${flat.length > 640 ? `… ${flat.slice(-640)}` : flat}` : base;
    record({ flow, step: name, ok: false, ms: Date.now() - started, detail: text.slice(0, 800) });
    return null;
  }
}
