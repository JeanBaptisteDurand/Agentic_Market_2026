/**
 * `node ops/rehearsal/src/run.ts site` (after `all`, the network still up): the local indexer on the
 * local mirror node, the fake attacker, the demo runner without its key (it says it cannot run now,
 * as on a VPS before its key), and the built site served as the Caddyfile serves it, with its
 * Content-Security-Policy (`site.ts`). Then: `SITE_URL=<printed origin> STRICT=1 node web/scripts/check-site.ts`.
 * Every process of this command listens on 127.0.0.1 only and stops on Ctrl-C.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { localAccounts } from "./accounts.ts";
import { OUT_DIR, REHEARSAL_ENV, REPO_ROOT } from "./env.ts";
import { readerCopy } from "./flows.ts";
import { applyLocalProfile } from "./profile.ts";
import type { LocalStandIns } from "./setup.ts";
import { caddyfileCsp, startSiteServer } from "./site.ts";

export const SITE_PORT = 18_150;
export const SITE_API_PORT = 18_151;

export async function runSiteServer(): Promise<void> {
  const standIns = JSON.parse(readFileSync(`${OUT_DIR}/stand-ins.json`, "utf8")) as LocalStandIns;
  await applyLocalProfile(standIns);
  const accounts = await localAccounts(REHEARSAL_ENV.MIRROR_NODE_URL);
  const reader = readerCopy();
  const { startIndexerHttp } = await import("./indexer.ts");
  const api = await startIndexerHttp({ readerCopy: reader.path, accounts, manifestDirs: [`${OUT_DIR}/skill`, `${OUT_DIR}/manifests`], port: SITE_API_PORT });
  const { startAttacker } = await import("../../../services/attacker/src/server.ts");
  const attacker = await startAttacker({ port: 0 });
  const runner = await import("../../../services/demo-runner/src/index.ts");
  const config = runner.loadConfig({ DEMO_RUNNER_PORT: "0", DEMO_RUNNER_STATE_DIR: join(OUT_DIR, "demo-runner"), DEMO_RUNNER_ATTACKER_ORIGIN: attacker.origin, DEMO_RUNNER_DEPLOYMENTS_FILE: reader.path, MIRROR_NODE_URL: REHEARSAL_ENV.MIRROR_NODE_URL });
  const budget = runner.createDemoBudget({ counter: runner.fileTotalCounter(join(config.stateDir, "budget.json")), total: config.totalCap, perRun: config.perRun });
  const { realSealedRunner } = await import("../../../services/demo-runner/src/wire.ts");
  const { runner: sealed, missing } = await realSealedRunner(config, budget);
  const demo = await runner.startDemoRunner({ sealed, budget, account: null, attackerOrigin: config.attackerOrigin, sealedPerHour: config.runsPerHour, secrets: [], host: "127.0.0.1", port: 0 });
  const csp = caddyfileCsp(REPO_ROOT);
  const site = await startSiteServer({ root: join(REPO_ROOT, "web/dist"), csp, upstreams: { api: api.url, attacker: attacker.origin, demoRunner: demo.origin }, port: SITE_PORT });
  process.stdout.write(`site ${site.origin} (CSP of ops/vps/Caddyfile.sealcell), indexer ${api.url}, attacker ${attacker.origin}, demo runner ${demo.origin} (sealed side ${sealed ? "on" : `off: missing ${missing.join(", ")}`})\n`);
}
