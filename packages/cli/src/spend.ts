/**
 * The day's spending of the init wallet, shared by the bridge and the MCP server (two
 * processes): `spend.json` in the config folder, updated under a file lock, so that "read
 * the total, check the caps (I11), add the amount" is one step for both processes and two
 * payments at the same time cannot both pass a cap.
 */
import { decideSpend, formatUsdc, utcDay, type SpendCaps, type SpendDecision, type SpendGuard } from "@am/sdk";
import { z } from "zod";
import { readTextIfExists, withFileLock, writeAtomic } from "./secureFile.ts";

const SpendFileSchema = z.object({
  version: z.literal(1),
  /** UTC day → Circle USDC base units spent that day. */
  days: z.record(z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.string().regex(/^(0|[1-9]\d*)$/)),
});
type SpendFile = z.infer<typeof SpendFileSchema>;

/** Days kept in the file (the cap only needs today). */
const KEEP_DAYS = 14;

async function readFile(path: string): Promise<SpendFile> {
  const text = await readTextIfExists(path);
  if (text === null) return { version: 1, days: {} };
  const parsed = SpendFileSchema.safeParse(JSON.parse(text));
  // A damaged counter must not reset the caps to zero: refuse to spend instead.
  if (!parsed.success) throw new Error(`${path} is damaged: refusing to spend until it is fixed or removed`);
  return parsed.data;
}

async function writeFile(path: string, file: SpendFile): Promise<void> {
  const days = Object.keys(file.days).sort().slice(-KEEP_DAYS);
  const kept: Record<string, string> = {};
  for (const day of days) kept[day] = file.days[day] ?? "0";
  await writeAtomic(path, `${JSON.stringify({ version: 1, days: kept }, null, 2)}\n`);
}

export type FileSpendGuard = SpendGuard & { caps: SpendCaps };

export function createFileSpendGuard(options: { path: string; caps: SpendCaps; now?: () => number }): FileSpendGuard {
  const now = options.now ?? (() => Date.now());
  const lockPath = `${options.path}.lock`;
  return {
    caps: options.caps,
    reserve(amount: bigint): Promise<SpendDecision & { day: string }> {
      return withFileLock(lockPath, async () => {
        const day = utcDay(now());
        const file = await readFile(options.path);
        const decision = decideSpend(amount, BigInt(file.days[day] ?? "0"), options.caps);
        if (decision.allowed) {
          file.days[day] = decision.spentAfter.toString();
          await writeFile(options.path, file);
        }
        return { ...decision, day };
      });
    },
    release(day: string, amount: bigint): Promise<void> {
      return withFileLock(lockPath, async () => {
        const file = await readFile(options.path);
        const next = BigInt(file.days[day] ?? "0") - amount;
        file.days[day] = (next < 0n ? 0n : next).toString();
        await writeFile(options.path, file);
      });
    },
    async spentToday(): Promise<bigint> {
      const file = await readFile(options.path);
      return BigInt(file.days[utcDay(now())] ?? "0");
    },
  };
}

/** "0.15 of 1 USDC today (0.20 per call)". */
export function describeCaps(spentToday: bigint, caps: SpendCaps): string {
  return `${formatUsdc(spentToday, { minFractionDigits: 2 })} of ${formatUsdc(caps.daily, { minFractionDigits: 2 })} USDC today (${formatUsdc(caps.perCall, { minFractionDigits: 2 })} per call)`;
}
