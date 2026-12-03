/**
 * The gate's plan maker: one paid call to the private inference gateway, a strict reading of
 * the answer, and a deterministic plan when the answer cannot be used. The HTTP call (x402,
 * paid from the machine's account) lives behind `PlanModelClient`, written by the gate.
 */
import { LIMITS } from "../limits.ts";
import type { Plan } from "../types.ts";
import { checkPlanInput, fallbackPlan } from "./fallback.ts";
import { PlanParseError, checkPlan, parsePlanAnswer } from "./parse.ts";
import { type PlanModelRequest, type PlanPromptInput, buildPlanPrompt } from "./prompt.ts";

export interface PlanModelClient {
  /**
   * Sends the request to the gateway's `/v1/chat/completions` (one x402 payment) and returns
   * the text of the first choice. Called once per job: no retry, the call is paid.
   */
  complete(request: PlanModelRequest): Promise<string>;
}

export type PlanResult = {
  plan: Plan;
  /** "model" when the gateway's answer was used. */
  source: "model" | "fallback";
  /** Why the fallback was used (an error code, never the answer itself). */
  reason?: string;
};

/**
 * Makes the edit plan. Before the paid call, it refuses a target the worker would refuse and
 * clips too short for any segment (PlanParseError BAD_TARGET or NO_USABLE_CLIP): no plan could
 * come of them. After the call, it always returns a plan that passes the worker's check.
 */
export async function makePlan(client: PlanModelClient, input: PlanPromptInput): Promise<PlanResult> {
  const targetSeconds = input.targetSeconds ?? LIMITS.defaultTargetSeconds;
  checkPlanInput(input.clips, targetSeconds);
  const fallback = (reason: string): PlanResult => ({
    plan: checkPlan(fallbackPlan(input.clips, targetSeconds), input.clips),
    source: "fallback",
    reason,
  });
  let answer: string;
  try {
    answer = await client.complete(buildPlanPrompt(input));
  } catch {
    return fallback("MODEL_CALL_FAILED");
  }
  try {
    return { plan: parsePlanAnswer(answer, { clips: input.clips }), source: "model" };
  } catch (error) {
    if (error instanceof PlanParseError) return fallback(error.code);
    throw error;
  }
}
