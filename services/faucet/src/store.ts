/**
 * What the faucet remembers, in its state folder:
 * - `served.jsonl`: one line per grant `{address, account, hbar, usdc, txId, at, status}`,
 *   append-only. **The source of truth for I12** (spec S4 § 2): every address served and the USDC
 *   it was given. `status: "pending"` is a grant whose outcome was unknown when it was answered
 *   (its `txId` is on the mirror node if it went through); `"sent"` a confirmed one.
 *   No IP address and no device id in it (it is public).
 * - `limits.json`: when each client key, address and device was last served (keys hashed with
 *   `salt`, a random value of this faucet), and the day's totals, so a restart resets nothing.
 */
import { createHash, randomBytes } from "node:crypto";
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

export const ServedLineSchema = z.object({
  address: z.string().regex(/^0x[0-9a-f]{40}$/),
  account: z.string().regex(/^0\.0\.\d+$/).nullable(),
  /** Decimal HBAR and USDC given (`"1"`, `"0.50"`). */
  hbar: z.string(),
  usdc: z.string(),
  /** Base units, for the indexer. */
  usdcBaseUnits: z.string().regex(/^\d+$/),
  txId: z.string(),
  funder: z.string().regex(/^0\.0\.\d+$/),
  at: z.string(),
  /** Absent on lines written before it existed: read as "sent". */
  status: z.enum(["sent", "pending"]).optional(),
});
export type ServedLine = z.infer<typeof ServedLineSchema>;

const LimitsSchema = z.object({
  version: z.literal(1),
  /** Hashed key → ms of the last grant (or reservation). */
  last: z.record(z.string(), z.number()),
  /** UTC day → grants and USDC base units given. */
  days: z.record(z.string(), z.object({ grants: z.number().int().min(0), usdc: z.string().regex(/^\d+$/) })),
  /** Hashed network (IPv4 /24, IPv6 /48) → ms of its grants in the window (absent in files written before it). */
  networks: z.record(z.string(), z.array(z.number())).optional(),
});
export type Limits = z.infer<typeof LimitsSchema>;

export class FaucetStore {
  readonly dir: string;
  #salt: Buffer | null = null;
  #limits: Limits | null = null;

  constructor(dir: string) {
    this.dir = dir;
  }

  async #ensure(): Promise<void> {
    if (this.#salt !== null && this.#limits !== null) return;
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const saltPath = join(this.dir, "salt");
    try {
      this.#salt = Buffer.from((await readFile(saltPath, "utf8")).trim(), "hex");
      if (this.#salt.length !== 32) throw new Error("bad salt");
    } catch {
      this.#salt = randomBytes(32);
      await writeFile(saltPath, `${this.#salt.toString("hex")}\n`, { mode: 0o600 });
    }
    try {
      const parsed = LimitsSchema.safeParse(JSON.parse(await readFile(join(this.dir, "limits.json"), "utf8")));
      // A damaged file must not reset the limits to zero: refuse to serve until it is fixed.
      if (!parsed.success) throw new Error("damaged");
      this.#limits = parsed.data;
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") this.#limits = { version: 1, last: {}, days: {} };
      else throw new Error("the faucet's limits.json is damaged: refusing to serve until it is fixed or removed");
    }
  }

  /** A hashed key: the faucet never stores a client's address or device id. */
  async hashKey(kind: string, value: string): Promise<string> {
    await this.#ensure();
    return createHash("sha256").update(this.#salt as Buffer).update(`${kind}:${value}`).digest("hex").slice(0, 32);
  }

  async limits(): Promise<Limits> {
    await this.#ensure();
    return this.#limits as Limits;
  }

  /** Writes the limits (atomically) after a change; drops entries older than `keepMs`. */
  async saveLimits(now: number, keepMs: number): Promise<void> {
    const limits = await this.limits();
    for (const [key, at] of Object.entries(limits.last)) if (now - at > keepMs) delete limits.last[key];
    for (const [key, times] of Object.entries(limits.networks ?? {})) {
      const kept = times.filter((at) => now - at <= keepMs);
      if (kept.length === 0) delete limits.networks![key];
      else limits.networks![key] = kept;
    }
    for (const day of Object.keys(limits.days).sort().slice(0, -7)) delete limits.days[day];
    const path = join(this.dir, "limits.json");
    await writeFile(`${path}.tmp`, `${JSON.stringify(limits)}\n`, { mode: 0o600 });
    await rename(`${path}.tmp`, path);
  }

  async appendServed(line: ServedLine): Promise<void> {
    await this.#ensure();
    await appendFile(join(this.dir, "served.jsonl"), `${JSON.stringify(ServedLineSchema.parse(line))}\n`, { mode: 0o644 });
  }

  async served(): Promise<ServedLine[]> {
    let text: string;
    try {
      text = await readFile(join(this.dir, "served.jsonl"), "utf8");
    } catch {
      return [];
    }
    return text
      .split("\n")
      .filter((l) => l.trim() !== "")
      .flatMap((l) => {
        try {
          const parsed = ServedLineSchema.safeParse(JSON.parse(l));
          return parsed.success ? [parsed.data] : [];
        } catch {
          return [];
        }
      });
  }
}
