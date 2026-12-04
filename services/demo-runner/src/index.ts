/** `@am/demo-runner`: the site's trapped-skill button and the split screen's left side (spec S4 § 3). See README.md. */
export { createDemoRunnerApp, redactor, type DemoRun, type DemoRunnerDeps, type RunStatus, type ClientKey } from "./app.ts";
export { createDemoBudget, fileTotalCounter, MAX_TOTAL_USDC, BudgetError, type DemoBudget } from "./budget.ts";
export { loadConfig, type DemoRunnerConfig } from "./config.ts";
export { guardedFetch, runLeftSide, LeftRefused, type LeftOutcome } from "./left.ts";
export { cliSealedRunner, readTrappedResult, DemoRunError, DEMO_README, SKILL_ID, type SealedRunner, type SealedRunOutcome, type SealedResult } from "./sealed.ts";
export { startDemoRunner, socketClient, forwardedClient, type RunningDemoRunner } from "./server.ts";
