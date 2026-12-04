/**
 * The local network profile for a command a person types (`docs/rehearsal.md` § 7): the runbook's own
 * commands (`node enclave/deploy/src/cli/admit.ts …`, `node services/verifier/src/cli.ts …`,
 * `node packages/cli/src/cli.ts …`) run unchanged, and only the network they reach is the local one.
 *
 *   export NODE_OPTIONS="--import ./ops/rehearsal/src/preload.ts"     # from the repository root
 *
 * It applies the same profile as the harness's flows (`applyLocalProfile`, profile.ts): the sdk's testnet
 * objects, viem's chain, `Client.forTestnet()` and the EIP-712 domains point at the local network, the
 * external block at the stand-ins of `run.ts runbook-env`, and a fetch guard refuses any URL that is not
 * on this machine. It must be loaded from the same checkout as the command (one copy of `@am/sdk`).
 *
 * Fail-closed: it refuses to load (the command does not start) unless the guarded local mode is on in the
 * environment (`HEDERA_LOCAL_REHEARSAL=1` and every address on 127.0.0.1, the relay answering 298) and the
 * stand-ins file exists. It never weakens a script's own guard: a script with no local mode still refuses
 * it (`assertTestnet`). Remote URLs the command tried are printed on stderr at exit.
 */
import { existsSync, readFileSync } from "node:fs";
import { localRehearsal } from "../../src/localRehearsal.ts";
import { STANDINS_FILE } from "./env.ts";
import type { LocalStandIns } from "./setup.ts";

function refuse(message: string): never {
  process.stderr.write(`rehearsal preload: ${message}\n`);
  process.exit(3);
}

let local;
try {
  local = localRehearsal(process.env);
} catch (error) {
  refuse(error instanceof Error ? error.message : "the local mode is malformed");
}
if (local === null) refuse("HEDERA_LOCAL_REHEARSAL=1 is not set: this preload runs only against the local network (unset NODE_OPTIONS for testnet)");
const standInsFile = process.env["REHEARSAL_STANDINS_FILE"] ?? STANDINS_FILE;
if (!existsSync(standInsFile)) refuse(`no stand-ins at ${standInsFile}: run node ops/rehearsal/src/run.ts runbook-env <folder> first`);
const standIns = JSON.parse(readFileSync(standInsFile, "utf8")) as LocalStandIns;

const { applyLocalProfile, refusedUrls } = await import("./profile.ts");
await applyLocalProfile(standIns, process.env);
process.on("exit", () => {
  if (refusedUrls.length > 0) process.stderr.write(`rehearsal preload: refused remote URLs: ${[...new Set(refusedUrls)].join(" ")}\n`);
});
