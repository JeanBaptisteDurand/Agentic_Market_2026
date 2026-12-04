#!/usr/bin/env node
/**
 * `node ops/rehearsal/src/run.ts setup|flows|all|chaos|site|clean|runbook-env|runbook-deployments` (after `ops/rehearsal/local-node.sh start`).
 * Runs only against the local network (guarded local mode, chain 298, every address on 127.0.0.1).
 */
import { runSetup } from "./setup.ts";

const what = process.argv[2] ?? "all";
if (what === "clean") {
  // this rehearsal's containers and images only (label am.rehearsal=rehearsal2)
  const { removeRehearsalContainers, removeRehearsalImages } = await import("./skillMachine.ts");
  // and the forge broadcasts of chain 298 (git-ignored; ops/test/recordDeploymentLocal.test.ts refuses to run over them)
  const { existsSync, readdirSync, rmSync } = await import("node:fs");
  const { REPO_ROOT } = await import("./env.ts");
  const broadcast = `${REPO_ROOT}contracts/broadcast`;
  const local = existsSync(broadcast) ? readdirSync(broadcast).map((d) => `${broadcast}/${d}/298`).filter((d) => existsSync(d)) : [];
  for (const d of local) rmSync(d, { recursive: true, force: true });
  process.stdout.write(`containers removed: ${removeRehearsalContainers().length}, images removed: ${removeRehearsalImages().length}, chain 298 broadcasts removed: ${local.length}\n`);
  process.exit(0);
}
if (what === "runbook-env") {
  // a throwaway clone: the stand-ins, three more accounts, and its .env (docs/rehearsal.md § 7)
  const { runRunbookEnv } = await import("./runbookEnv.ts");
  await runRunbookEnv();
  process.exit(0);
}
if (what === "runbook-deployments") {
  // a throwaway clone: deployments/hedera-testnet.json from the local file, as the runbook commits it (§ 7)
  const { runRunbookDeployments } = await import("./runbookEnv.ts");
  runRunbookDeployments();
  process.exit(0);
}
if (what === "site") {
  // the built site behind the Caddyfile's CSP, against the local indexer, for check-site.ts (docs/rehearsal.md § 8)
  const { runSiteServer } = await import("./siteRun.ts");
  await runSiteServer();
  await new Promise<void>((done) => {
    process.once("SIGINT", () => done());
    process.once("SIGTERM", () => done());
  });
  process.exit(0);
}
if (what === "chaos") {
  // after `setup`: the infrastructure fails on purpose, one fault at a time (docs/chaos.md)
  const { runChaos } = await import("./chaos.ts");
  await runChaos(process.argv.slice(3));
  process.exit(0);
}
if (what === "setup" || what === "all") await runSetup();
if (what === "flows" || what === "all") {
  const { runFlows } = await import("./flows.ts");
  await runFlows(process.argv.slice(3));
}
// the machines and the fleet host keep their servers and timers: the run is over
process.exit(0);
