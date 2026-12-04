#!/usr/bin/env node
/**
 * `node ops/rehearsal/src/run.ts setup|flows|all` (after `ops/rehearsal/local-node.sh start`).
 * Runs only against the local network (guarded local mode, chain 298, every address on 127.0.0.1).
 */
import { runSetup } from "./setup.ts";

const what = process.argv[2] ?? "all";
if (what === "setup" || what === "all") await runSetup();
if (what === "flows" || what === "all") {
  const { runFlows } = await import("./flows.ts");
  await runFlows(process.argv.slice(3));
}
// the machines and the fleet host keep their servers and timers: the run is over
process.exit(0);
