/**
 * The faucet's served list (`services/faucet`, `served.jsonl`: docs/contracts/services.md), read
 * from the same machine when `API_FAUCET_SERVED_FILE` is set. It is the faucet's own record of
 * every grant, `sent` (confirmed) or `pending` (the outcome was unknown when it answered): both
 * count as funded by us (I12). It adds to the grants read from the faucet's public USDC transfers
 * on the mirror node; a grant whose transaction the mirror node already showed counts once.
 *
 * Counting a `pending` grant that never went through as funded by us can only lower the external
 * figure, never raise it: the honest side of I12.
 */
import { open } from "node:fs/promises";
import { z } from "zod";
import { isEntityId } from "@am/sdk";

/** The fields the indexer needs from one line (the faucet's `ServedLineSchema`; other fields are ignored). */
export const ServedLineSchema = z.object({
  address: z.string().regex(/^0x[0-9a-f]{40}$/),
  account: z.string().refine(isEntityId).nullable(),
  usdcBaseUnits: z.string().regex(/^\d{1,30}$/),
  txId: z.string().max(80),
  /** Absent on lines written before it existed: read as "sent". */
  status: z.enum(["sent", "pending"]).optional(),
});
export type ServedLine = z.infer<typeof ServedLineSchema>;

/** The file is read up to this size (the faucet's daily cap keeps it far below). */
export const SERVED_FILE_MAX_BYTES = 4 * 1024 * 1024;

export type ServedFile = { kind: "absent" } | { kind: "read"; lines: ServedLine[]; skipped: number; truncated: boolean } | { kind: "error"; error: string };

export async function readServedFile(path: string): Promise<ServedFile> {
  let text: string;
  let truncated = false;
  try {
    const handle = await open(path, "r");
    try {
      const buffer = Buffer.alloc(SERVED_FILE_MAX_BYTES + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      truncated = bytesRead > SERVED_FILE_MAX_BYTES;
      text = buffer.subarray(0, Math.min(bytesRead, SERVED_FILE_MAX_BYTES)).toString("utf8");
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
    return { kind: "error", error: "the faucet's served list cannot be read" };
  }
  const rows = text.split("\n");
  if (truncated) rows.pop(); // the last line may be cut
  const lines: ServedLine[] = [];
  let skipped = 0;
  for (const row of rows) {
    if (row.trim() === "") continue;
    try {
      const parsed = ServedLineSchema.safeParse(JSON.parse(row));
      if (parsed.success) lines.push(parsed.data);
      else skipped++;
    } catch {
      skipped++;
    }
  }
  return { kind: "read", lines, skipped, truncated };
}
