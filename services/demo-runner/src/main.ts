import { join } from "node:path";
import { aiUnitPrice } from "@am/sdk";
import { privateKeyToAccount } from "viem/accounts";
import { createAiBudget, createDemoBudget, fileDayCounter, fileTotalCounter } from "./budget.ts";
import { loadConfig } from "./config.ts";
import { startDemoRunner } from "./server.ts";
import { realAiRelay, realSealedRunner } from "./wire.ts";

// The site's "Try the trapped skill" button (spec S4 § 3) and its AI chat (README, "The AI chat").
// Run: node src/main.ts. It prints its start-up line only: no request, no address, never the key.
const config = loadConfig(process.env);
const budget = createDemoBudget({ counter: fileTotalCounter(join(config.stateDir, "budget.json")), total: config.totalCap, perRun: config.perRun });
const aiBudget = createAiBudget({ counter: fileDayCounter(join(config.stateDir, "ai-budget.json")), daily: config.aiDailyCap, perPack: config.aiPackPrice, total: budget });
const { runner, missing } = await realSealedRunner(config, budget);
const ai = await realAiRelay(config, aiBudget);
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
  ai: {
    relay: ai.relay,
    budget: aiBudget,
    model: config.aiModel,
    unitPrice: aiUnitPrice(config.aiModel) ?? 0n,
    payer: config.account ? { account: config.account.accountId, address: privateKeyToAccount(config.account.privateKey).address.toLowerCase() as `0x${string}` } : null,
    perClient: config.aiPerClient,
    perHour: config.aiPerHour,
  },
});
const notes = [runner ? "" : `sealed side not configured: missing ${missing.join(", ")}`, ai.relay ? "" : `AI chat not configured: missing ${ai.missing.join(", ")}`].filter(Boolean);
console.log(`demo runner listening on ${running.origin}${notes.length ? ` (${notes.join("; ")})` : ""}`);

const stop = () => void running.close().then(() => process.exit(0));
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
