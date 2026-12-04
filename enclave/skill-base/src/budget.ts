/**
 * The time budget of one call on a skill machine, from its gate config: what the call's work may
 * take at worst, so that every inner limit ends before the outer one and the payer always gets the
 * innermost report (the worker's time-out, the plan's fallback), never the machine's own time-out.
 *
 * From the inside out (docs/contracts/skill-machine.md, "Time limits, end to end"):
 * 1. the supervisor kills a worker command at `worker.timeoutMs`;
 * 2. the gate waits for its done report until that limit plus the grace (`DEFAULT_GRACE_MS`);
 * 3. the video-cut driver runs two commands (analyze, render) and buys one plan in between, which
 *    the gate bounds by `PLAN_BUDGET_MS` (past it, the fallback plan);
 * 4. the gate's own steps (inputs written, outputs read, `/in` emptied twice): `GATE_STEPS_MS`;
 * 5. the kit's request limit (`requestTimeoutMs`) must cover 1 to 4: `workBudgetMs` ≤ it (tested
 *    for every shipped skill), and the gate starts a call from its queue only while the time left
 *    still covers the budget (otherwise `503 busy`, not charged).
 */
import type { GateConfig } from "./config.ts";
import { DEFAULT_GRACE_MS } from "./worker.ts";

/** The most the gate waits for the plan purchase (video-cut), after which the fallback plan is used. */
export const PLAN_BUDGET_MS = 30_000;

/** The gate's own steps of one call: the inputs written to `/in`, the outputs read, `/in` emptied before and after. */
export const GATE_STEPS_MS = 2_000;

/** The worker commands a call runs, in order, for this driver. */
export function workerRuns(config: GateConfig): string[] {
  return config.driver === "video-cut" ? ["analyze", "render"] : [config.worker.mode];
}

/**
 * The worst time of one call's work on the gate (ms): each worker command up to its limit plus the
 * gate's grace, the plan purchase, the gate's own steps. `graceMs` and `planBudgetMs`: the gate's
 * own (a test gate may use others).
 */
export function workBudgetMs(config: GateConfig, graceMs: number = DEFAULT_GRACE_MS, planBudgetMs: number = PLAN_BUDGET_MS): number {
  const runs = workerRuns(config).length * (config.worker.timeoutMs + graceMs);
  const plan = config.driver === "video-cut" ? planBudgetMs : 0;
  return runs + plan + GATE_STEPS_MS;
}
