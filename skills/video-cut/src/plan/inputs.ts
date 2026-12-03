/**
 * The tool's text inputs (manifest.json `tool.inputs`) as the gate turns them into job fields,
 * before it asks for payment. The manifest has file and text inputs only, so the promo's length
 * comes as text.
 */
import { LIMITS } from "../limits.ts";
import { WorkerError } from "../worker/errors.ts";

/**
 * `seconds`: the promo's length as one or two digits, 5 to 60; absent or empty gives 30.
 * Throws WorkerError("BAD_TARGET"), the worker's code for the same field (`targetSeconds`).
 */
export function parseSecondsInput(text: string | undefined): number {
  if (text === undefined || text === "") return LIMITS.defaultTargetSeconds;
  const seconds = /^\d{1,2}$/.test(text) ? Number(text) : Number.NaN;
  if (!(seconds >= LIMITS.minTargetSeconds && seconds <= LIMITS.maxTargetSeconds)) {
    throw new WorkerError(
      "BAD_TARGET",
      `seconds: a whole number from ${LIMITS.minTargetSeconds} to ${LIMITS.maxTargetSeconds}`,
    );
  }
  return seconds;
}
