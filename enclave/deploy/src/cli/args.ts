/** Small helpers shared by the operator CLIs. */
import { readFileSync } from "node:fs";

/** The paths of the string values still marked TODO (`image`, `extraEnv.GATEWAY_URL`, `redpillAcceptedComposeHashes[0]`). */
export function todoFields(value: unknown, path = ""): string[] {
  if (typeof value === "string") return /todo/i.test(value) ? [path || "(the value)"] : [];
  if (Array.isArray(value)) return value.flatMap((v, i) => todoFields(v, `${path}[${i}]`));
  if (typeof value === "object" && value !== null) return Object.entries(value).flatMap(([k, v]) => todoFields(v, path ? `${path}.${k}` : k));
  return [];
}

/** Reads a JSON config file; refuses values still marked TODO, naming each one. */
export function readJsonConfig(path: string): Record<string, unknown> {
  const text = readFileSync(path, "utf8");
  if (/"[^"]*todo[^"]*"/i.test(text)) {
    let fields: string[] = [];
    try {
      fields = todoFields(JSON.parse(text));
    } catch {
      // not JSON: the generic message
    }
    throw new Error(`${path} still has TODO values${fields.length ? ` (${fields.join(", ")})` : ""}: fill them first`);
  }
  const value = JSON.parse(text) as unknown;
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${path} is not a JSON object`);
  return value as Record<string, unknown>;
}

/**
 * `readJsonConfig` for a CLI: any refusal (missing file, TODO left, not JSON, not an object) is one
 * line on stderr through `fail()`, never a stack trace.
 */
export function readJsonConfigOrFail(path: string): Record<string, unknown> {
  try {
    return readJsonConfig(path);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT") fail(`${path} does not exist: copy the example next to it and fill it`);
    if (error instanceof SyntaxError) fail(`${path} is not valid JSON`);
    return fail(error instanceof Error ? (error.message.split("\n")[0] as string) : `cannot read ${path}`);
  }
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
