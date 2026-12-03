/** Small helpers shared by the operator CLIs. */
import { readFileSync } from "node:fs";

/** Reads a JSON config file; refuses values still marked TODO. */
export function readJsonConfig(path: string): Record<string, unknown> {
  const text = readFileSync(path, "utf8");
  if (/"[^"]*todo[^"]*"/i.test(text)) throw new Error(`${path} still has TODO values: fill them first`);
  const value = JSON.parse(text) as unknown;
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${path} is not a JSON object`);
  return value as Record<string, unknown>;
}

/** Prints a result as JSON on stdout. */
export function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)}\n`);
}

/** Stops with a message on stderr (never a secret: callers pass their own words). */
export function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}
