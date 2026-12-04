/**
 * The demo account's budget: **2 USDC in total, ever** (spec S4 § 3 and § 4), not per day.
 *
 * It is the sdk's spend guard (the same rule as the init wallet's caps, I11) over a counter that
 * ignores the day: the "daily" cap becomes a total cap. The total is kept in a file, so a restart
 * spends nothing more. A damaged file refuses every payment rather than starting again at zero.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { createSpendGuard, type DayCounter, type SpendCaps, type SpendGuard } from "@am/sdk";

/** The hard ceiling: no setting can raise the demo account's total above 2 USDC. */
export const MAX_TOTAL_USDC = 2_000_000n;

export type BudgetFile = { version: 1; spent: string };

export class BudgetError extends Error {
  override name = "BudgetError";
}

/** A counter of the total spent, in a JSON file (one process; the guard serializes). */
export function fileTotalCounter(path: string): DayCounter {
  async function read(): Promise<bigint> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return 0n;
      throw new BudgetError("the demo budget file cannot be read: refusing to spend");
    }
    try {
      const json = JSON.parse(text) as BudgetFile;
      if (json.version !== 1 || !/^\d{1,20}$/.test(json.spent)) throw new Error("bad");
      return BigInt(json.spent);
    } catch {
      throw new BudgetError("the demo budget file is damaged: refusing to spend until it is fixed");
    }
  }
  return {
    get: () => read(),
    async add(_day, amount) {
      const next = (await read()) + amount;
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(`${path}.tmp`, `${JSON.stringify({ version: 1, spent: (next < 0n ? 0n : next).toString() })}\n`, { mode: 0o600 });
      await rename(`${path}.tmp`, path);
    },
  };
}

export type DemoBudget = SpendGuard & { caps: SpendCaps; spent(): Promise<bigint> };

export function createDemoBudget(options: { counter: DayCounter; total: bigint; perRun: bigint }): DemoBudget {
  const caps: SpendCaps = { perCall: options.perRun, daily: options.total < MAX_TOTAL_USDC ? options.total : MAX_TOTAL_USDC };
  const guard = createSpendGuard({ counter: options.counter, caps });
  return { ...guard, caps, spent: () => guard.spentToday() };
}
