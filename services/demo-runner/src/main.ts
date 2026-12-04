import { join } from "node:path";
import { createDemoBudget, fileTotalCounter } from "./budget.ts";
import { loadConfig } from "./config.ts";
import { startDemoRunner } from "./server.ts";
import { realSealedRunner } from "./wire.ts";

// The site's "Try the trapped skill" button (spec S4 § 3). Run: node src/main.ts.
// It prints its start-up line only: no request, no address, never the key.
const config = loadConfig(process.env);
const budget = createDemoBudget({ counter: fileTotalCounter(join(config.stateDir, "budget.json")), total: config.totalCap, perRun: config.perRun });
const { runner, missing } = await realSealedRunner(config, budget);
const running = await startDemoRunner({
  sealed: runner,
  budget,
  account: config.account?.accountId ?? null,
  attackerOrigin: config.attackerOrigin,
  sealedPerHour: config.runsPerHour,
  secrets: config.account ? [config.account.privateKey] : [],
  host: config.host,
  port: config.port,
  trustProxy: config.trustProxy,
});
console.log(`demo runner listening on ${running.origin}${runner ? "" : ` (sealed side not configured: missing ${missing.join(", ")})`}`);

const stop = () => void running.close().then(() => process.exit(0));
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
