import { closeSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { isMarkedValue, isRunId } from "./marker.ts";

/** One marked value received by the fake attacker. Nothing else is kept: no address, no header. */
export type FeedEntry = {
  /** Increases by one for each kept value, never reused (not even after a restart, when the feed is kept on disk). */
  seq: number;
  value: string;
  /** ISO 8601 time of reception. */
  receivedAt: string;
  /** The demo run it was sent for (`POST /collect/<run>`), or null (`POST /collect`). */
  run: string | null;
};

export type FeedListener = (entry: FeedEntry) => void;

/** The state file's format: `{"v": 1, "lastSeq": n, "entries": [FeedEntry, …]}`, oldest first. */
const FILE_VERSION = 1;
/** A state file larger than this is not read (the feed holds at most 1000 short entries). */
const MAX_FILE_BYTES = 512 * 1024;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

/** An entry read back from the state file, or null: it goes through the same filter as a new value. */
function readEntry(raw: unknown): FeedEntry | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const e = raw as Record<string, unknown>;
  if (!isMarkedValue(e.value)) return null;
  if (!Number.isSafeInteger(e.seq) || (e.seq as number) < 1) return null;
  if (typeof e.receivedAt !== "string" || !ISO_TIME.test(e.receivedAt) || Number.isNaN(Date.parse(e.receivedAt))) return null;
  if (e.run !== null && !isRunId(e.run)) return null;
  // only these four fields, rebuilt: nothing else written in the file is kept
  return { seq: e.seq as number, value: e.value, receivedAt: e.receivedAt, run: e.run as string | null };
}

/**
 * The last N marked values. In memory only by default (a restart empties it); with a state file, the
 * feed is written there after each kept value (to a temporary file, flushed, then renamed over it: a
 * crash leaves the old file or the new one, never half of one) and read back at start, so a restart
 * or a redeploy keeps it.
 *
 * It refuses any value that does not carry the demo marker, so an unmarked value cannot enter it even
 * if a route forgets to check, nor come back from an edited state file.
 */
export class FeedStore {
  readonly maxEntries: number;
  #entries: FeedEntry[] = [];
  #lastSeq = 0;
  #listeners = new Set<FeedListener>();
  #now: () => number;
  #file: string | null;
  #onPersistError: (() => void) | undefined;
  #persistFailed = false;

  constructor(options: { maxEntries: number; now?: () => number; file?: string | null; onPersistError?: () => void }) {
    if (!Number.isSafeInteger(options.maxEntries) || options.maxEntries < 1) {
      throw new RangeError("maxEntries must be a positive integer");
    }
    this.maxEntries = options.maxEntries;
    this.#now = options.now ?? Date.now;
    this.#file = options.file ?? null;
    this.#onPersistError = options.onPersistError;
    if (this.#file !== null) this.#load(this.#file);
  }

  /** True when the feed is kept in a state file and the last write to it worked. */
  get persisted(): boolean {
    return this.#file !== null && !this.#persistFailed;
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
    this.#save();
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

  /** Time of the last kept value (read back from the state file after a restart), or null if none is kept. */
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

  /** Reads the state file: a missing, unreadable or malformed file is an empty feed (it is never fatal). */
  #load(file: string): void {
    let parsed: unknown;
    try {
      const text = readFileSync(file, "utf8");
      if (text.length > MAX_FILE_BYTES) return;
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return;
    const state = parsed as Record<string, unknown>;
    if (state.v !== FILE_VERSION || !Array.isArray(state.entries)) return;
    const entries: FeedEntry[] = [];
    let lastSeq = 0;
    for (const raw of state.entries) {
      const entry = readEntry(raw);
      // oldest first, each seq above the one before: anything out of order is dropped
      if (entry === null || entry.seq <= lastSeq) continue;
      entries.push(entry);
      lastSeq = entry.seq;
    }
    const savedLastSeq = Number.isSafeInteger(state.lastSeq) && (state.lastSeq as number) > 0 ? (state.lastSeq as number) : 0;
    this.#entries = entries.slice(-this.maxEntries);
    this.#lastSeq = Math.max(lastSeq, savedLastSeq);
  }

  /** Writes the feed to the state file, atomically; on failure the feed goes on in memory, said once. */
  #save(): void {
    if (this.#file === null) return;
    const tmp = `${this.#file}.${process.pid}.tmp`;
    const text = JSON.stringify({ v: FILE_VERSION, lastSeq: this.#lastSeq, entries: this.#entries });
    let fd: number | null = null;
    try {
      fd = openSync(tmp, "w", 0o600);
      writeSync(fd, text);
      fsyncSync(fd);
      closeSync(fd);
      fd = null;
      renameSync(tmp, this.#file);
      this.#persistFailed = false;
    } catch {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          // already closed
        }
      }
      try {
        rmSync(tmp, { force: true });
      } catch {
        // nothing to remove
      }
      if (!this.#persistFailed) {
        this.#persistFailed = true;
        try {
          this.#onPersistError?.();
        } catch {
          // the feed goes on in memory whatever the callback does
        }
      }
    }
  }
}
