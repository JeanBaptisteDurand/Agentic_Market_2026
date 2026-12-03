/**
 * Service logs: sizes, durations and codes, never content (spec S2 § 1). The containers' logs are
 * not public (`public_logs: false`), and the serial console that Phala reads gets nothing secret.
 *
 * By construction a log line only holds an event name and short scalar fields: numbers,
 * booleans, and short tokens (route names, status words, ids). Anything else (a body, a prompt, a
 * long string) is dropped before it is written. Registered secrets are scrubbed as a second guard.
 */

export type LogValue = string | number | boolean | null | undefined;
export type LogFields = Record<string, LogValue>;
export type LogLevel = "info" | "warn" | "error";
export type LogSink = (line: string) => void;

export type Logger = {
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  /** A value that must never appear in a log line (scrubbed if it ever does). */
  addSecret(secret: string): void;
};

/** A short token: route paths, ids, hex hashes, words. No spaces runs, no quotes, no braces. */
const SAFE_TOKEN = /^[A-Za-z0-9_.:/@+=-]{0,80}$/;
const SAFE_EVENT = /^[a-z][a-z0-9.-]{0,63}$/;
/** Short human words for reasons ("facilitator unreachable"): letters, digits, spaces, a few marks. */
const SAFE_WORDS = /^[A-Za-z0-9 _.,:/()-]{0,120}$/;

function clean(value: LogValue): LogValue {
  if (value === null || value === undefined || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (SAFE_TOKEN.test(value) || SAFE_WORDS.test(value)) return value;
  return "[dropped]";
}

export function createLogger(options: { sink?: LogSink; now?: () => Date; base?: LogFields } = {}): Logger {
  const sink = options.sink ?? ((line: string) => process.stdout.write(`${line}\n`));
  const now = options.now ?? (() => new Date());
  const secrets = new Set<string>();
  const write = (level: LogLevel, event: string, fields: LogFields = {}) => {
    const out: Record<string, LogValue> = { t: now().toISOString(), level, event: SAFE_EVENT.test(event) ? event : "event.dropped" };
    for (const [key, value] of Object.entries({ ...options.base, ...fields })) {
      if (!/^[a-zA-Z][a-zA-Z0-9]{0,31}$/.test(key) || key in out) continue;
      out[key] = clean(value);
    }
    let line = JSON.stringify(out);
    for (const secret of secrets) {
      if (secret.length >= 16 && line.toLowerCase().includes(secret)) line = line.split(new RegExp(escapeRegExp(secret), "gi")).join("[redacted]");
    }
    sink(line);
  };
  return {
    info: (event, fields) => write("info", event, fields),
    warn: (event, fields) => write("warn", event, fields),
    error: (event, fields) => write("error", event, fields),
    addSecret(secret) {
      const s = secret.toLowerCase();
      secrets.add(s);
      if (s.startsWith("0x")) secrets.add(s.slice(2));
    },
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A logger that writes nothing (tests that do not look at logs). */
export const silentLogger: Logger = { info() {}, warn() {}, error() {}, addSecret() {} };
