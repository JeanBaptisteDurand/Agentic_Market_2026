/**
 * The real sealed runner and AI relay: the CLI's chain reads and x402 payer, with the demo
 * account's key and the demo budget as the payer's guard (2 USDC in total; the AI also under its
 * cap per UTC day). Loaded only by `main.ts`.
 */
import { readFile } from "node:fs/promises";
import { DeploymentsSchema, HEDERA_TESTNET_EXTERNAL, createJsonRpcClient, createMirrorNodeClient, serverRelays, type Deployments } from "@am/sdk";
import { privateKeyToAccount } from "viem/accounts";
import { chainReadsFrom } from "../../../packages/cli/src/chain.ts";
import { createInitWalletSigner, createX402Payer } from "../../../packages/cli/src/payments.ts";
import { createAiRelay, type AiRelay } from "./ai.ts";
import type { AiBudget, DemoBudget } from "./budget.ts";
import type { DemoRunnerConfig } from "./config.ts";
import { cliSealedRunner, type SealedRunner } from "./sealed.ts";

async function readDeployments(file: string): Promise<Deployments | null> {
  return readFile(file, "utf8")
    .then((t) => DeploymentsSchema.parse(JSON.parse(t)))
    .catch(() => null);
}

function readsOf(config: DemoRunnerConfig, deployments: Deployments) {
  const rpc = createJsonRpcClient({ relays: serverRelays(config.backupRelayUrl) });
  const mirror = createMirrorNodeClient({ baseUrl: config.mirrorNodeUrl });
  return chainReadsFrom({
    rpc,
    mirror,
    contracts: {
      enclaveRegistry: deployments.contracts.EnclaveRegistry?.address ?? null,
      skillRegistry: deployments.contracts.SkillRegistry?.address ?? null,
      receiptVotes: deployments.contracts.ReceiptVotes?.address ?? null,
    },
    identityRegistry: HEDERA_TESTNET_EXTERNAL.erc8004.identity,
  });
}

/** Null (with the reason) when something is missing: the service then answers 503 on POST /run. */
export async function realSealedRunner(config: DemoRunnerConfig, budget: DemoBudget): Promise<{ runner: SealedRunner | null; missing: string[] }> {
  const missing: string[] = [];
  if (config.account === null) missing.push("DEMO_RUNNER_ACCOUNT_ID and DEMO_RUNNER_PRIVATE_KEY");
  if (config.machineUrl === null) missing.push("DEMO_RUNNER_MACHINE_URL");
  const deployments = await readDeployments(config.deploymentsFile);
  if (deployments?.contracts.EnclaveRegistry === undefined || deployments.contracts.SkillRegistry === undefined) missing.push(`${config.deploymentsFile} with EnclaveRegistry and SkillRegistry`);
  if (missing.length > 0 || config.account === null || config.machineUrl === null || deployments === null) return { runner: null, missing };

  const reads = readsOf(config, deployments);
  const signer = await createInitWalletSigner({ accountId: config.account.accountId, privateKey: config.account.privateKey });
  const payer = createX402Payer({ signer, guard: budget, payToReads: reads });
  const payerAddress = privateKeyToAccount(config.account.privateKey).address.toLowerCase() as `0x${string}`;
  return { runner: cliSealedRunner({ reads, fetch: globalThis.fetch, machineUrl: config.machineUrl, payer, payerAddress, maxPerRun: config.perRun }), missing };
}

/** The site's AI chat relay; null (with the reason) when something is missing: `/ai/credit` and `/ai/sealed` then answer 503. */
export async function realAiRelay(config: DemoRunnerConfig, budget: AiBudget): Promise<{ relay: AiRelay | null; missing: string[] }> {
  const missing: string[] = [];
  if (config.account === null) missing.push("DEMO_RUNNER_ACCOUNT_ID and DEMO_RUNNER_PRIVATE_KEY");
  if (config.gatewayUrl === null) missing.push("DEMO_RUNNER_GATEWAY_URL");
  const deployments = await readDeployments(config.deploymentsFile);
  if (deployments?.contracts.EnclaveRegistry === undefined) missing.push(`${config.deploymentsFile} with EnclaveRegistry`);
  if (missing.length > 0 || config.account === null || config.gatewayUrl === null || deployments === null) return { relay: null, missing };

  const reads = readsOf(config, deployments);
  const signer = await createInitWalletSigner({ accountId: config.account.accountId, privateKey: config.account.privateKey });
  const account = privateKeyToAccount(config.account.privateKey);
  const relay = createAiRelay({
    gatewayUrl: config.gatewayUrl,
    reads,
    fetch: globalThis.fetch,
    payer: createX402Payer({ signer, guard: budget, payToReads: reads }),
    payerAddress: account.address.toLowerCase() as `0x${string}`,
    payerAccount: config.account.accountId,
    signMessage: (message) => account.signMessage({ message }),
    model: config.aiModel,
    packPrice: config.aiPackPrice,
    budget,
  });
  return { relay, missing };
}
