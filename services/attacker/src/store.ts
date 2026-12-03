import { isMarkedValue, isRunId } from "./marker.ts";

/** One marked value received by the fake attacker. Nothing else is kept: no address, no header. */
export type FeedEntry = {
  /** Increases by one for each kept value, never reused. */
  seq: number;
  value: string;
  /** ISO 8601 time of reception. */
  receivedAt: string;
  /** The demo run it was sent for (`POST /collect/<run>`), or null (`POST /collect`). */
  run: string | null;
};

export type FeedListener = (entry: FeedEntry) => void;

/**
 * The last N marked values, in memory only (a restart empties it).
 * It refuses any value that does not carry the demo marker, so an unmarked value
 * cannot enter it even if a route forgets to check.
 */
export class FeedStore {
  readonly maxEntries: number;
  #entries: FeedEntry[] = [];
  #lastSeq = 0;
  #listeners = new Set<FeedListener>();
  #now: () => number;

  constructor(options: { maxEntries: number; now?: () => number }) {
    if (!Number.isSafeInteger(options.maxEntries) || options.maxEntries < 1) {
      throw new RangeError("maxEntries must be a positive integer");
    }
    this.maxEntries = options.maxEntries;
    this.#now = options.now ?? Date.now;
  }

  /**
   * Keeps a marked value, tagged with its demo run if any, and returns its entry;
   * returns null (and keeps nothing) for anything else, or for a malformed run id.
   */
  add(value: unknown, run: string | null = null): FeedEntry | null {
    if (!isMarkedValue(value)) return null;
    if (run !== null && !isRunId(run)) return null;
    this.#lastSeq += 1;
    const entry: FeedEntry = {
      seq: this.#lastSeq,
      value,
      receivedAt: new Date(this.#now()).toISOString(),
      run,
    };
    this.#entries.push(entry);
    if (this.#entries.length > this.maxEntries) this.#entries.shift();
    for (const listener of this.#listeners) {
      try {
        listener(entry);
      } catch {
        // A failing listener must not stop the others; nothing is logged.
      }
    }
    return entry;
  }

  /** Entries with a sequence number above `since` (and of the demo run `run`, if given), oldest first. */
  list(since = 0, run?: string): FeedEntry[] {
    return this.#entries.filter((entry) => entry.seq > since && (run === undefined || entry.run === run));
  }

  get lastSeq(): number {
    return this.#lastSeq;
  }

  /** Time of the last kept value, or null if none was kept since the start. */
  get updatedAt(): string | null {
    return this.#entries.at(-1)?.receivedAt ?? null;
  }

  subscribe(listener: FeedListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  get listenerCount(): number {
    return this.#listeners.size;
  }
}
