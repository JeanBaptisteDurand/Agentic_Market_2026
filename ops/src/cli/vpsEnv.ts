/**
 * `node ops/scripts/vps-env.ts --dotenv <server .env> [--out ops/vps] [--dry-run]`
 *
 * Writes `env/<service>.env` (each VPS service's own settings only, 0600) and `compose.env` (the
 * compose variables, public) from the server's `.env`. Prints names only, never a value.
 * Exit: 0 written, 1 refused or something a service needs is missing, 2 bad usage.
 */
import { parseArgs } from "node:util";
import { Redactor, loadEnv, redactingPrinter } from "../env.ts";
import { dockerBridgeGateways, splitEnv, writeSplit } from "../vpsEnv.ts";
import type { CliIo } from "./createTopics.ts";

export type VpsEnvDeps = {
  /** The gateways of this host's docker bridge networks (default: asks docker). */
  dockerGateways?: () => readonly string[];
};

export async function vpsEnvCli(argv: string[], io: CliIo = {}, deps: VpsEnvDeps = {}): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, strict: true, options: { dotenv: { type: "string" }, out: { type: "string", default: "ops/vps" }, "dry-run": { type: "boolean", default: false } } }));
  } catch {
    values = null;
  }
  if (!values?.dotenv) {
    (io.err ?? ((t) => process.stderr.write(t)))("usage: vps-env --dotenv <server .env> [--out ops/vps] [--dry-run]\n");
    return 2;
  }
  let loaded;
  try {
    // only the file: the shell's own variables never reach a service
    loaded = loadEnv({ envFile: values.dotenv, shell: {} });
  } catch (error) {
    (io.err ?? ((t) => process.stderr.write(t)))(`vps-env: ${error instanceof Error ? error.message : "cannot read the env file"}\n`);
    return 1;
  }
  const print = redactingPrinter(new Redactor(loaded.env), io.out, io.err);
  const map = new Map(Object.entries(loaded.env).filter((e): e is [string, string] => typeof e[1] === "string"));
  // docker is asked only when the edge is not on loopback
  const bind = map.get("SEALCELL_EDGE_BIND")?.trim();
  const gateways = bind && bind !== "127.0.0.1" ? (deps.dockerGateways ?? dockerBridgeGateways)() : [];
  const split = splitEnv(map, gateways);
  if (split.problems.length) {
    for (const p of split.problems) print.error(`refused: ${p}`);
    print.error("nothing written");
    return 1;
  }
  for (const [file, pairs] of Object.entries(split.files)) print.line(`${values.out}/${file}: ${pairs.length ? pairs.map(([k]) => k).join(", ") : "(no setting)"}`);
  if (!values["dry-run"]) writeSplit(values.out, split.files);
  const missing = Object.entries(split.missing);
  for (const [service, names] of missing) print.line(`MISSING for ${service}: ${names.join(", ")}`);
  print.line(values["dry-run"] ? "dry run: nothing written" : `written (mode 0600): ${Object.keys(split.files).length} files`);
  return missing.length ? 1 : 0;
}
