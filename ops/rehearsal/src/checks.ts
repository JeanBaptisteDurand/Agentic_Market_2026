/**
 * Pure verdicts of two steps whose outcome may go either way on the local network, so each branch is
 * checked rather than only recorded (no network, no clock: tested in test/checks.test.ts).
 */

/** What the harness reads after the first `video-cut` call: the gate's plan events, the provider and the ledger. */
export type FirstPlanEvidence = {
  /** The gate's `plan.*` log events, formatted as `<event>[ <code>][ <amount>][ signed=<bool>]`. */
  events: string[];
  /** Completions of kind `video-cut-plan` the model provider stand-in served so far. */
  providerPlans: number;
  /** The skill ledger's lines as `<kind>:<amount in base units>`. */
  ledger: string[];
};

export type Verdict = { ok: true; branch: string } | { ok: false; why: string };

/**
 * B15 with the prepaid credit (PR 70): on its first call the gate either buys the AI plan or keeps its
 * price for the next one. Exactly one of two shapes passes:
 * - bought: one `plan.bought 0.015`, no other plan event, one provider completion of kind
 *   video-cut-plan, one `usdc-cost:15000` line on the skill's ledger;
 * - not bought: exactly `plan.not.bought insufficient-funds signed=false`, then `plan.price.kept 0.015`
 *   (plan-reserve), no provider completion of kind video-cut-plan, no `usdc-cost:15000` line.
 * Anything else (another refusal code, a plan bought with no cost line, a price not kept) fails.
 */
export function firstPlanVerdict(e: FirstPlanEvidence): Verdict {
  const costLines = e.ledger.filter((l) => l === "usdc-cost:15000").length;
  const shown = `events [${e.events.join(", ")}], provider plans ${e.providerPlans}, usdc-cost:15000 lines ${costLines}`;
  if (e.events.some((x) => x.startsWith("plan.bought"))) {
    const ok = e.events.length === 1 && e.events[0] === "plan.bought 0.015" && e.providerPlans === 1 && costLines === 1;
    return ok ? { ok: true, branch: "the plan was bought on the first call (0.015 to the gateway, one cost line)" } : { ok: false, why: `a plan bought, but not exactly once with its cost line: ${shown}` };
  }
  const ok = e.events.length === 2 && e.events[0] === "plan.not.bought insufficient-funds signed=false" && e.events[1] === "plan.price.kept 0.015" && e.providerPlans === 0 && costLines === 0;
  return ok ? { ok: true, branch: "fallback plan on the first call: not bought for lack of funds (nothing signed), its price 0.015 kept from the split" } : { ok: false, why: `neither the bought shape nor the insufficient-funds fallback with the price kept: ${shown}` };
}

/**
 * B13 (§ 5.2): the AI agent, planned from another config folder of the same owner, must get a name the
 * indexer did not already list for that owner. `listed` is what the indexer listed for the owner before
 * `fleet_plan`; `earlier` is the name the fleet flow launched in this same invocation (null when it did
 * not run or did not launch): then the indexer must list it, or the check would prove nothing.
 */
export function b13Verdict(listed: string[], launched: string, earlier: string | null): Verdict {
  if (earlier !== null && !listed.includes(earlier)) return { ok: false, why: `the indexer does not list the agent launched earlier in this run (${earlier}): listed [${listed.join(", ")}]` };
  if (listed.includes(launched)) return { ok: false, why: `${launched} is already listed for the owner: [${listed.join(", ")}]` };
  return { ok: true, branch: `${launched}, not among the owner's listed names [${listed.join(", ") || "none"}]` };
}
