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
 * | `CREDIT_PROOF` | `optional` | `required`: a credit token needs the payer's `x-credit-proof` |
 * | `RECEIPT_AUDIT` | `sync` | verify RedPill's receipt before answering (`sync`) or right after (`async`) |
 * | `REDPILL_COST_PER_DAY_FLUSH_MS` | one day | how often the off-chain costs are declared |
 * | `SITE_URL` | none | our site, for the machine's page in the ERC-8004 file |
 */
import { BRAND } from "@am/sdk";
import { CostMeter, createLogger, createMachineFromEnv, readMachineEnv, scheduleCostLines, serveMachine } from "@am/enclave-kit";
import { z } from "zod";
import { CreditBook } from "./credits.ts";
import { installGateway } from "./gateway.ts";
import { createAciVerifier, ProviderGuard } from "./provider.ts";

const GatewayEnvSchema = z.object({
  REDPILL_API_KEY: z.string().min(8),
  REDPILL_BASE_URL: z.url({ protocol: /^https$/ }).default("https://api.redpill.ai/v1"),
  REDPILL_ACCEPTED_COMPOSE_HASHES: z
    .string()
    .default("")
    .transform((v) => v.split(",").map((s) => s.trim().replace(/^0x/, "").toLowerCase()).filter((s) => s.length > 0))
    .refine((list) => list.every((h) => /^[0-9a-f]{64}$/.test(h)), "compose hashes are 64 hex digits"),
  CREDIT_PROOF: z.enum(["optional", "required"]).default("optional"),
  RECEIPT_AUDIT: z.enum(["sync", "async"]).default("sync"),
  REDPILL_COST_PER_DAY_FLUSH_MS: z.coerce.number().int().min(60_000).default(86_400_000),
  SITE_URL: z.url({ protocol: /^https$/ }).optional(),
});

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
      requestTimeoutMs: 120_000,
    },
    env,
    log,
  );
  const guard = new ProviderGuard({ verifier: createAciVerifier({ baseURL: gw.REDPILL_BASE_URL, acceptedComposeHashes: gw.REDPILL_ACCEPTED_COMPOSE_HASHES }), log });
  const credits = new CreditBook({ machine: machine.keys.address, signer: machine.keys.account, requireProof: gw.CREDIT_PROOF === "required" });
  const costs = new CostMeter();
  installGateway({ machine, guard, credits, costs, log, upstream: { baseURL: gw.REDPILL_BASE_URL, apiKey: gw.REDPILL_API_KEY }, receiptAudit: gw.RECEIPT_AUDIT });
  scheduleCostLines({ ledger: machine.ledger, meter: costs, fixed: [{ vendor: "phala", microUsdPerDay: env.VM_COST_MICRO_USD_PER_DAY }], periodMs: gw.REDPILL_COST_PER_DAY_FLUSH_MS });
  serveMachine(machine, env.PORT, log);
  void guard.ensure();
  await machine.start();
}

main().catch((error: unknown) => {
  // The reason only: never an environment value.
  process.stderr.write(`gateway stopped: ${error instanceof Error ? error.message : "unknown error"}\n`);
  process.exit(1);
});
