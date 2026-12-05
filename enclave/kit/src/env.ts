/**
 * Reading a machine's environment the way Docker Compose hands it over.
 *
 * A compose passes each optional secret as `NAME: ${NAME}`; when Phala's encrypted env file does
 * not set it, Docker Compose substitutes an empty string, not nothing. Measured on Hedera testnet
 * on December 5, 2026: every machine stopped at boot with `bad environment: PUBLIC_URL,
 * HEDERA_JSON_RPC_BACKUP_URL`, because an empty string is not a URL.
 *
 * So an empty value (or only blanks) means **unset**: the setting takes its default, or stays
 * absent. Two exceptions keep an empty value from ever widening trust:
 * - a required setting is still missing (an empty `REDPILL_API_KEY` stops the gateway);
 * - the names in `refuseEmpty` (a pin, an allowlist, a cap or a registry, whose absence would mean
 *   "no limit" or "no check") are refused when empty: the machine stops and names them.
 *
 * Errors name the variables, never their values.
 */
import type { z } from "zod";

export type RawEnv = Record<string, string | undefined>;

/** True for `""` and blanks: what Docker Compose gives for an unset `${NAME}`. */
export function isEmptyEnvValue(value: string | undefined): boolean {
  return value !== undefined && value.trim() === "";
}

/**
 * A copy of `env` without its empty values, and the names in `refuseEmpty` that were empty.
 * Names outside the schema are dropped too when empty (harmless: the schemas strip unknown keys).
 */
export function withoutEmptyValues(env: RawEnv, refuseEmpty: readonly string[] = []): { env: RawEnv; emptyRefused: string[] } {
  const out: RawEnv = {};
  const emptyRefused: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (isEmptyEnvValue(value)) {
      if (refuseEmpty.includes(name)) emptyRefused.push(name);
      continue;
    }
    out[name] = value;
  }
  return { env: out, emptyRefused: emptyRefused.sort() };
}

/**
 * Parses a machine's environment with `schema`, an empty value meaning unset (see above).
 * Throws `bad environment: A, B` with the names of the bad, missing or refused-empty variables.
 */
export function parseMachineEnv<S extends z.ZodType>(schema: S, env: RawEnv, options: { refuseEmpty?: readonly string[] } = {}): z.infer<S> {
  const { env: present, emptyRefused } = withoutEmptyValues(env, options.refuseEmpty ?? []);
  const parsed = schema.safeParse(present);
  const bad = new Set<string>(emptyRefused);
  if (!parsed.success) for (const issue of parsed.error.issues) bad.add(issue.path.join("."));
  if (bad.size > 0 || !parsed.success) throw new Error(`bad environment: ${[...bad].join(", ")}`);
  return parsed.data;
}

/**
 * What Docker Compose hands a service from its `environment`: each value written `${NAME}` is
 * replaced by `NAME` of the encrypted env file, or by `""` when the file does not set it (the
 * December 5 failure). Other values are kept as written. Used by the tests and the runbook check.
 */
export function composeServiceEnv(environment: Record<string, string>, encrypted: RawEnv = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(environment)) {
    const ref = /^\$\{([A-Z][A-Z0-9_]*)\}$/.exec(value);
    out[name] = ref ? (encrypted[ref[1] as string] ?? "") : value;
  }
  return out;
}
