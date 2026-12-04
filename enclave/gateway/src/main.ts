/**
 * The gateway's entry point, in its sealed machine (`node enclave/gateway/src/main.ts`).
 *
 * Environment: the kit's (`readMachineEnv`: PORT, PUBLIC_URL, ENCLAVE_REGISTRY, relays,
 * FACILITATOR_URLS…) plus:
 * | Variable | Default | What |
 * |---|---|---|
 * | `REDPILL_API_KEY` | required | secret: passed encrypted by Phala (`allowed_envs`), never in the compose |
 * | `REDPILL_BASE_URL` | `https://api.redpill.ai/v1` | the provider (measured: written in the compose) |
 * | `REDPILL_ACCEPTED_COMPOSE_HASHES` | empty | the provider gateway's accepted compose hashes, comma separated (measured) |
 * | `CREDIT_PROOF` | `required` | a credit token needs the payer's `x-credit-proof` (bound to its payer); `optional` accepts a bare token |
 * | `RECEIPT_AUDIT` | `sync` | verify RedPill's receipt before answering (`sync`) or right after (`async`) |
 * | `REDPILL_COST_PER_DAY_FLUSH_MS` | one day | how often the off-chain costs are declared |
 * | `SITE_URL` | none | our site, for the machine's page in the ERC-8004 file |
 * | `PROVIDER_DAILY_BUDGET_USD` | `20` | provider cost allowed per UTC day, estimated from each request's size before forwarding; past it, `503` (a safety net next to RedPill's own spend limit) |
 */
import { createServer } from "node:http";
import { BRAND } from "@am/sdk";
import { CostMeter, createLogger, createMachineFromEnv, readMachineEnv, scheduleCostLines } from "@am/enclave-kit";
import { serve } from "@hono/node-server";
import { ProviderBudget } from "./budget.ts";
import { CreditBook } from "./credits.ts";
import { GatewayEnvSchema } from "./env.ts";
import { GATEWAY_MACHINE_LIMITS, GATEWAY_REQUEST_TIMEOUT_MS, installGateway } from "./gateway.ts";
import { createAciVerifier, ProviderGuard } from "./provider.ts";

async function main(): Promise<void> {
  const log = createLogger({ base: { role: "inference" } });
  const env = readMachineEnv();
  const parsed = GatewayEnvSchema.safeParse(process.env);
  if (!parsed.success) throw new Error(`bad environment: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
  const gw = parsed.data;
  log.addSecret(gw.REDPILL_API_KEY);
  const publicUrl = env.PUBLIC_URL?.replace(/\/+$/, "");
  const machine = await createMachineFromEnv(
    {
      role: "inference",
      identity: {
        name: `${BRAND.displayName} private inference gateway`,
        description: "Sells private AI in x402 (Circle USDC on Hedera): open models on a verified confidential GPU, reached from an Intel TDX machine admitted on Hedera. Pays its model provider off chain, and says so in its ledger.",
        services: [
          ...(publicUrl ? [{ name: "x402", endpoint: `${publicUrl}/v1/credits` }, { name: "x402-sealed", endpoint: `${publicUrl}/sealed/v1` }, { name: "tee-attestation", endpoint: `${publicUrl}/attestation` }] : []),
          ...(gw.SITE_URL ? [{ name: "web", endpoint: `${gw.SITE_URL.replace(/\/+$/, "")}/machines` }] : []),
        ],
      },
      maxInFlightPerPayer: 20,
      // under the x402 payment's window: an honest buyer's call always ends in time to settle
      requestTimeoutMs: GATEWAY_REQUEST_TIMEOUT_MS,
      // Long coding sessions: 12 MB AI bodies (the large calls wait in the front door's own pool).
      ...GATEWAY_MACHINE_LIMITS,
    },
    env,
    log,
  );
  const guard = new ProviderGuard({ verifier: createAciVerifier({ baseURL: gw.REDPILL_BASE_URL, acceptedComposeHashes: gw.REDPILL_ACCEPTED_COMPOSE_HASHES }), log });
  const credits = new CreditBook({ machine: machine.keys.address, signer: machine.keys.account, requireProof: gw.CREDIT_PROOF === "required" });
  const costs = new CostMeter();
  const budget = new ProviderBudget({ dailyMicroUsd: gw.PROVIDER_DAILY_BUDGET_USD });
  const front = installGateway({ machine, guard, credits, costs, budget, log, upstream: { baseURL: gw.REDPILL_BASE_URL, apiKey: gw.REDPILL_API_KEY }, receiptAudit: gw.RECEIPT_AUDIT });
  scheduleCostLines({ ledger: machine.ledger, meter: costs, fixed: [{ vendor: "phala", microUsdPerDay: env.VM_COST_MICRO_USD_PER_DAY }], periodMs: gw.REDPILL_COST_PER_DAY_FLUSH_MS });
  // As the kit's serveMachine, but serving the front door (the large calls' pool) before the machine's app.
  serve({ fetch: front.fetch, port: env.PORT, createServer });
  log.info("machine.listening", { port: env.PORT, role: machine.config.role });
  void guard.ensure();
  await machine.start();
}

main().catch((error: unknown) => {
  // The reason only: never an environment value.
  process.stderr.write(`gateway stopped: ${error instanceof Error ? error.message : "unknown error"}\n`);
  process.exit(1);
});
