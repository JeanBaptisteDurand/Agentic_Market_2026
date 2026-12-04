/**
 * The real sealed runner: the CLI's chain reads and x402 payer, with the demo account's key and
 * the demo budget as the payer's guard (2 USDC in total). Loaded only by `main.ts`.
 */
import { readFile } from "node:fs/promises";
import { DeploymentsSchema, HEDERA_TESTNET_EXTERNAL, createJsonRpcClient, createMirrorNodeClient, serverRelays } from "@am/sdk";
import { privateKeyToAccount } from "viem/accounts";
import { chainReadsFrom } from "../../../packages/cli/src/chain.ts";
import { createInitWalletSigner, createX402Payer } from "../../../packages/cli/src/payments.ts";
import type { DemoBudget } from "./budget.ts";
import type { DemoRunnerConfig } from "./config.ts";
import { cliSealedRunner, type SealedRunner } from "./sealed.ts";

/** Null (with the reason) when something is missing: the service then answers 503 on POST /run. */
export async function realSealedRunner(config: DemoRunnerConfig, budget: DemoBudget): Promise<{ runner: SealedRunner | null; missing: string[] }> {
  const missing: string[] = [];
  if (config.account === null) missing.push("DEMO_RUNNER_ACCOUNT_ID and DEMO_RUNNER_PRIVATE_KEY");
  if (config.machineUrl === null) missing.push("DEMO_RUNNER_MACHINE_URL");
  const deployments = await readFile(config.deploymentsFile, "utf8")
    .then((t) => DeploymentsSchema.parse(JSON.parse(t)))
    .catch(() => null);
  if (deployments?.contracts.EnclaveRegistry === undefined || deployments.contracts.SkillRegistry === undefined) missing.push(`${config.deploymentsFile} with EnclaveRegistry and SkillRegistry`);
  if (missing.length > 0 || config.account === null || config.machineUrl === null || deployments === null) return { runner: null, missing };

  const rpc = createJsonRpcClient({ relays: serverRelays(config.backupRelayUrl) });
  const mirror = createMirrorNodeClient({ baseUrl: config.mirrorNodeUrl });
  const reads = chainReadsFrom({
    rpc,
    mirror,
    contracts: {
      enclaveRegistry: deployments.contracts.EnclaveRegistry?.address ?? null,
      skillRegistry: deployments.contracts.SkillRegistry?.address ?? null,
      receiptVotes: deployments.contracts.ReceiptVotes?.address ?? null,
    },
    identityRegistry: HEDERA_TESTNET_EXTERNAL.erc8004.identity,
  });
  const signer = await createInitWalletSigner({ accountId: config.account.accountId, privateKey: config.account.privateKey });
  const payer = createX402Payer({ signer, guard: budget, payToReads: reads });
  const payerAddress = privateKeyToAccount(config.account.privateKey).address.toLowerCase() as `0x${string}`;
  return { runner: cliSealedRunner({ reads, fetch: globalThis.fetch, machineUrl: config.machineUrl, payer, payerAddress, maxPerRun: config.perRun }), missing };
}
