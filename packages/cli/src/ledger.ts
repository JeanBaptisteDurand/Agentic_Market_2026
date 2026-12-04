/**
 * What the workstation keeps about its payments and what it sent:
 * - `receipts.jsonl`: one signed receipt per line (`signedReceiptToJson`), after its check;
 * - `leaks.json`: the leak counter (spec S3 § 4, ARCHITECTURE F8), shared by the bridge and
 *   the MCP server, counted before encryption, per destination. "Sent in clear to unverified
 *   machines" must stay 0: no code path sends content to a machine before I1 said yes.
 * Neither file holds request content or a key.
 */
import { SignedReceiptSchema, signedReceiptFromJson, signedReceiptToJson, type SignedReceipt } from "@am/sdk";
import { z } from "zod";
import { appendLine, readTextIfExists, withFileLock, writeAtomic } from "./secureFile.ts";

// ---------------------------------------------------------------- receipts.jsonl

export type ReceiptStore = {
  append(signed: SignedReceipt): Promise<void>;
  /** Every well-formed receipt, oldest first (shape only: they were checked before being written). */
  all(): Promise<SignedReceipt[]>;
};

export function createReceiptStore(path: string): ReceiptStore {
  return {
    async append(signed) {
      await appendLine(path, signedReceiptToJson(SignedReceiptSchema.parse(signed)));
    },
    async all() {
      const text = await readTextIfExists(path);
      if (text === null) return [];
      const out: SignedReceipt[] = [];
      for (const line of text.split("\n")) {
        if (line.trim() === "") continue;
        try {
          out.push(signedReceiptFromJson(line));
        } catch {
          // a damaged line is skipped, never shown
        }
      }
      return out;
    },
  };
}

// ---------------------------------------------------------------- leaks.json

const ByteCount = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const LeakFileSchema = z.object({
  version: z.literal(1),
  since: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  sentInClearToUnverifiedBytes: ByteCount,
  sentEncryptedToVerifiedBytes: ByteCount,
  requests: ByteCount,
  /** Per machine key: its role, the bytes sent to it (before encryption), the requests. */
  byMachine: z.record(z.string(), z.object({ role: z.string(), encryptedBytes: ByteCount, requests: ByteCount })),
});
export type LeakTotals = z.infer<typeof LeakFileSchema>;

export type LeakCounter = {
  /** Content sent with HPKE to a machine admitted on Hedera (counted in clear bytes, before encryption). */
  recordEncrypted(machine: { address: string; role: string }, bytes: number): Promise<void>;
  /** Content sent in clear to a machine not verified on Hedera. No code path calls it; it exists so the count would show it. */
  recordClearToUnverified(destination: string, bytes: number): Promise<void>;
  read(): Promise<LeakTotals>;
};

const isoNow = (now: () => number) => new Date(now()).toISOString().replace(/\.\d{3}Z$/, "Z");

export function createLeakCounter(path: string, now: () => number = () => Date.now()): LeakCounter {
  const lockPath = `${path}.lock`;
  const empty = (): LeakTotals => ({
    version: 1,
    since: isoNow(now),
    updatedAt: isoNow(now),
    sentInClearToUnverifiedBytes: 0,
    sentEncryptedToVerifiedBytes: 0,
    requests: 0,
    byMachine: {},
  });
  const read = async (): Promise<LeakTotals> => {
    const text = await readTextIfExists(path);
    if (text === null) return empty();
    const parsed = LeakFileSchema.safeParse(JSON.parse(text));
    if (!parsed.success) throw new Error(`${path} is damaged: remove it to start the count again`);
    return parsed.data;
  };
  // One update at a time in this process, in order, then the file lock (shared with the other
  // processes): many calls at once no longer race for the lock, where some waited past its
  // 10 s timeout and failed their request (docs/load.md: 20 large calls through the bridge).
  let queue: Promise<unknown> = Promise.resolve();
  const update = (change: (totals: LeakTotals) => void): Promise<void> => {
    const run = queue.then(() =>
      withFileLock(lockPath, async () => {
        const totals = await read();
        change(totals);
        totals.updatedAt = isoNow(now);
        await writeAtomic(path, `${JSON.stringify(totals, null, 2)}\n`);
      }),
    );
    queue = run.catch(() => undefined);
    return run;
  };
  return {
    read,
    recordEncrypted(machine, bytes) {
      return update((t) => {
        const key = machine.address.toLowerCase();
        const entry = t.byMachine[key] ?? { role: machine.role, encryptedBytes: 0, requests: 0 };
        entry.encryptedBytes += bytes;
        entry.requests += 1;
        entry.role = machine.role;
        t.byMachine[key] = entry;
        t.sentEncryptedToVerifiedBytes += bytes;
        t.requests += 1;
      });
    },
    recordClearToUnverified(_destination, bytes) {
      return update((t) => {
        t.sentInClearToUnverifiedBytes += bytes;
        t.requests += 1;
      });
    },
  };
}

/** "1.8 MB" style, for the status line. */
export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1)} kB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}
