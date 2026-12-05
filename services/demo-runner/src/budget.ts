/**
 * The demo account's budget: **a total, ever** (spec S4 § 3 and § 4), not per day: 2 USDC by
 * default, at most 20 since JB made the site's chat free for visitors on a shared test wallet
 * (5/12). The site's AI chat (`ai.ts`) spends from the same total, under its own cap per UTC day.
 *
 * It is the sdk's spend guard (the same rule as the init wallet's caps, I11) over a counter that
 * ignores the day: the "daily" cap becomes a total cap. The total is kept in a file, so a restart
 * spends nothing more. A damaged file refuses every payment rather than starting again at zero.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { decideSpend, formatUsdc, utcDay, type DayCounter, type SpendCaps, type SpendGuard } from "@am/sdk";

/** The hard ceiling: no setting can raise the demo account's total above 20 USDC (the shared test wallet's funding). */
export const MAX_TOTAL_USDC = 20_000_000n;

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

export type DemoBudget = SpendGuard & {
  caps: SpendCaps;
  spent(): Promise<bigint>;
  /**
   * The same total, under the same lock, with another per-payment cap: the AI's credit packs
   * (0.15 USDC each) are above the per-run cap of the trapped skill (0.05), but they count in the
   * same total (2 USDC at most, ever), so both sides together never pass it.
   */
  withPerCall(perCall: bigint): SpendGuard;
};

export function createDemoBudget(options: { counter: DayCounter; total: bigint; perRun: bigint; now?: () => number }): DemoBudget {
  const caps: SpendCaps = { perCall: options.perRun, daily: options.total < MAX_TOTAL_USDC ? options.total : MAX_TOTAL_USDC };
  const now = options.now ?? (() => Date.now());
  // One queue for every guard over this total: two payments at once cannot both pass the cap.
  let queue: Promise<unknown> = Promise.resolve();
  const serialized = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  };
  const guardOf = (perCall: bigint): SpendGuard => ({
    reserve: (amount) =>
      serialized(async () => {
        const day = utcDay(now());
        const decision = decideSpend(amount, await options.counter.get(day), { perCall, daily: caps.daily });
        if (decision.allowed) await options.counter.add(day, amount);
        return { ...decision, day };
      }),
    release: (day, amount) => serialized(() => options.counter.add(day, -amount)),
    spentToday: () => serialized(() => options.counter.get(utcDay(now()))),
  });
  const guard = guardOf(caps.perCall);
  return { ...guard, caps, spent: () => guard.spentToday(), withPerCall: guardOf };
}

/** Spending per UTC day, in a JSON file (the AI's daily budget: a restart spends nothing more). The last 7 days are kept. */
export function fileDayCounter(path: string): DayCounter {
  type DaysFile = { version: 1; days: Record<string, string> };
  async function read(): Promise<Record<string, string>> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return {};
      throw new BudgetError("the AI budget file cannot be read: refusing to spend");
    }
    try {
      const json = JSON.parse(text) as DaysFile;
      if (json.version !== 1 || typeof json.days !== "object" || json.days === null) throw new Error("bad");
      for (const [day, spent] of Object.entries(json.days)) if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || typeof spent !== "string" || !/^\d{1,20}$/.test(spent)) throw new Error("bad");
      return json.days;
    } catch {
      throw new BudgetError("the AI budget file is damaged: refusing to spend until it is fixed");
    }
  }
  return {
    get: async (day) => BigInt((await read())[day] ?? "0"),
    async add(day, amount) {
      const days = await read();
      const next = BigInt(days[day] ?? "0") + amount;
      days[day] = (next < 0n ? 0n : next).toString();
      const kept = Object.fromEntries(Object.entries(days).sort(([a], [b]) => (a < b ? 1 : -1)).slice(0, 7));
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(`${path}.tmp`, `${JSON.stringify({ version: 1, days: kept })}\n`, { mode: 0o600 });
      await rename(`${path}.tmp`, path);
    },
  };
}

/** The AI's budget: a cap per UTC day, inside the demo's total (both are reserved, or neither). */
export type AiBudget = SpendGuard & { cap: bigint };

export const AI_DAY_REFUSAL = "the demo's AI budget of this UTC day is spent";
export const TOTAL_REFUSAL = "the demo budget is spent";

/**
 * Each pack purchase is reserved first in the AI's day (`daily`, per UTC day) and then in the demo's
 * total (`total.withPerCall(perPack)`): refused by either, nothing is counted and nothing is signed.
 */
export function createAiBudget(options: { counter: DayCounter; daily: bigint; perPack: bigint; total: DemoBudget; now?: () => number }): AiBudget {
  const now = options.now ?? (() => Date.now());
  const total = options.total.withPerCall(options.perPack);
  let queue: Promise<unknown> = Promise.resolve();
  const serialized = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  };
  const caps: SpendCaps = { perCall: options.perPack, daily: options.daily };
  return {
    cap: options.daily,
    async reserve(amount) {
      const day = utcDay(now());
      const own = await serialized(async () => {
        const decision = decideSpend(amount, await options.counter.get(day), caps);
        if (decision.allowed) await options.counter.add(day, amount);
        return decision;
      });
      if (!own.allowed) {
        const message = own.reason === "over-daily-cap" ? `${AI_DAY_REFUSAL} (${formatUsdc(caps.daily)} USDC a day)` : own.message;
        return { ...own, message, day };
      }
      const shared = await total.reserve(amount);
      if (!shared.allowed) {
        await serialized(() => options.counter.add(day, -amount));
        return { ...shared, message: shared.reason === "over-daily-cap" ? TOTAL_REFUSAL : shared.message, day };
      }
      return { ...own, day };
    },
    async release(day, amount) {
      await serialized(() => options.counter.add(day, -amount));
      await total.release(day, amount);
    },
    spentToday: () => serialized(() => options.counter.get(utcDay(now()))),
  };
}
