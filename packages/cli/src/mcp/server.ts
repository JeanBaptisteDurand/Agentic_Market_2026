/**
 * The local MCP server (`<name> mcp`, stdio; spec S3 § 3, spec S7): the skill tools, the
 * wallet and proof tools, and the fleet tools of lane C (`registerFleetTools`), which get the
 * shared confirmation dialog of I15 through `FleetToolContext.confirm`.
 *
 * Tool descriptions are written by us; no creator text enters them. Every tool returns
 * `{ ok: true, … }` or `{ ok: false, error: { code, message } }` as structured content, with
 * the same JSON as text.
 */
import { BRAND, createMirrorNodeClient, type SignedReceipt } from "@am/sdk";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import { RECEIPT_VOTES_ABI, chainReadsFromConfig, type ChainReads } from "../chain.ts";
import { configPath, type ResolvedConfig } from "../config.ts";
import { createLeakCounter, createReceiptStore, type LeakCounter, type ReceiptStore } from "../ledger.ts";
import { createInitWalletSigner, createX402Payer } from "../payments.ts";
import { createFileSpendGuard, type FileSpendGuard } from "../spend.ts";
import { loadInitWallet } from "../wallets.ts";
import type { PayerHandle } from "../bridge/gateway.ts";
import { createConfirmer, type Confirmer } from "./confirm.ts";
import { registerFleetTools, type FleetToolContext } from "./fleet/index.ts";
import { fleetTemplates } from "./templatesTool.ts";
import { failure, skillAdd, skillList, skillRate, skillRun, skillSearch, type SkillRunInput, type ToolResult, type VoteSender } from "./skills.ts";
import { proofs, storePublish, walletStatus, type AccountSnapshot } from "./walletTools.ts";

export const MCP_SERVER_VERSION = "0.1.0";

export type McpDeps = {
  config: ResolvedConfig;
  reads: ChainReads;
  fetch: typeof globalThis.fetch;
  getPayer: () => Promise<PayerHandle>;
  guard: FileSpendGuard;
  leaks: LeakCounter;
  receipts: ReceiptStore;
  sendVote: VoteSender;
  accountInfo: (idOrAddress: string) => Promise<AccountSnapshot | null>;
  timestampOfEvmTx?: (hash: Hex) => Promise<string | null>;
  cwd: string;
  now?: () => number;
};

type Handler<A> = (args: A) => Promise<ToolResult>;

function asToolResponse(result: ToolResult) {
  return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result as Record<string, unknown>, isError: !result.ok };
}

async function guarded<A>(handler: Handler<A>, args: A) {
  try {
    return asToolResponse(await handler(args));
  } catch (error) {
    return asToolResponse(failure("internal-error", error instanceof Error ? error.message : String(error)));
  }
}

export function createMcpServer(deps: McpDeps): { server: McpServer; confirmer: Confirmer; fleetContext: FleetToolContext } {
  const server = new McpServer(
    { name: BRAND.name, version: MCP_SERVER_VERSION },
    {
      capabilities: { tools: {} },
      instructions: `${BRAND.displayName}: sealed skills and online agents on Hedera testnet. Skills run in machines verified on Hedera; payments come from a capped wallet (0.20 USDC per call, 1 USDC per day). Fleet spends ask the person to confirm in a dialog. Testnet only; not investment advice.`,
    },
  );
  const confirmer = createConfirmer(server.server);
  const skillDeps = { ...deps, confirmer };
  const walletDeps = deps;

  server.registerTool(
    "skill_search",
    {
      title: "Search sealed skills",
      description: "Search the store of sealed skills. Returns each skill's id, version, status (verified, flagged…), price in USDC, rating, votes, its creator's Hedera account (0.0.x), and its summary (filtered, display only). Signs and pays nothing.",
      inputSchema: { text: z.string().max(100).optional().describe("Words to look for in the id or summary; empty lists all") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (args) => guarded((a: { text?: string }) => skillSearch(skillDeps, a), args),
  );

  server.registerTool(
    "skill_list",
    {
      title: "Installed sealed skills",
      description: "The sealed skills installed on this workstation (the install records skill_add wrote): id, version, status (verified or flagged at install), price in USDC per call, installedAt, the path of its SKILL.md and whether that file is still the one generated at install. Reads local files only; signs and pays nothing.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => guarded(() => skillList(skillDeps), {}),
  );

  server.registerTool(
    "skill_add",
    {
      title: "Install a sealed skill",
      description: "Install a sealed skill by id. Reads its entry in SkillRegistry on Hedera, downloads its manifest, refuses it unless its keccak256 equals the hash on chain, and generates its SKILL.md from it. A verified skill installs; a flagged one only after you confirm in a dialog; pending, rejected or revoked skills are refused. Pays nothing.",
      inputSchema: { id: z.string().max(64).describe("The skill id, e.g. video-cut") },
      annotations: { openWorldHint: true },
    },
    (args) => guarded((a: { id: string }) => skillAdd(skillDeps, a), args),
  );

  server.registerTool(
    "skill_run",
    {
      title: "Run a sealed skill",
      description:
        "Run an installed sealed skill. Checks its machine on Hedera before sending anything, encrypts the files and the instruction to that machine, checks who gets paid, pays the skill's fixed price in USDC from the capped wallet (0.20 per call, 1 per day), checks the signed receipt, and writes the outputs as files (output_1, output_2… as in its SKILL.md). A flagged skill asks you to confirm first.",
      inputSchema: {
        id: z.string().max(64).describe("The skill id, e.g. video-cut"),
        files: z.array(z.string().max(1024)).max(20).optional().describe("Paths of the files for the skill's first files input (file_1 in its SKILL.md)"),
        instruction: z.string().max(2000).optional().describe("The text for the skill's first text input (text_1 in its SKILL.md)"),
        inputs: z
          .record(z.string().max(32), z.union([z.string().max(2000), z.array(z.string().max(1024)).max(20)]))
          .optional()
          .describe('Any input of the skill by its name in SKILL.md (file_1, file_2… or text_1, text_2…): a list of file paths for a files input, a text for a text input, e.g. {"file_2": ["subs.srt"], "text_2": "30"}'),
        outputDir: z.string().max(1024).optional().describe("Folder for the outputs (default: the current folder)"),
      },
      annotations: { openWorldHint: true },
    },
    (args) => guarded((a: SkillRunInput) => skillRun(skillDeps, a), args),
  );

  server.registerTool(
    "skill_rate",
    {
      title: "Rate a skill with a receipt",
      description: "Vote 1 to 5 for a skill in ReceiptVotes on Hedera, with an unused signed receipt of a call you paid. One vote per receipt, weighted by the amount paid. If the ReceiptVotes of the deployments file was retired, votes on the successor that Hedera names for it (one step only), else sends nothing. Costs a little HBAR for gas, no USDC.",
      inputSchema: { id: z.string().max(64).describe("The skill id"), rating: z.number().int().min(1).max(5).describe("1 to 5") },
      annotations: { openWorldHint: true },
    },
    (args) => guarded((a: { id: string; rating: number }) => skillRate(skillDeps, a), args),
  );

  server.registerTool(
    "wallet_status",
    {
      title: "Wallets, caps and spending",
      description: "The init wallet (pays AI and skills, capped) and the owner wallet (signs fleet orders): addresses, Hedera accounts, HBAR and USDC balances, caps, today's spending, last receipts. Never a key.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () => guarded(() => walletStatus(walletDeps), {}),
  );

  server.registerTool(
    "proofs",
    {
      title: "Proofs of the machines",
      description: "The machines used: the gateway's admission on Hedera and its GPU check, and each skill machine seen in your receipts, with whether it is admitted now and its HashScan link.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () => guarded(() => proofs(walletDeps), {}),
  );

  server.registerTool(
    "store_publish",
    {
      title: "Publish a skill (creators)",
      description: "For a skill creator: send a skill's source folder to the verifier, which builds its image from the source, then publish it. Not available yet: it returns not-supported and sends nothing.",
      inputSchema: { folder: z.string().max(1024).describe("The skill's source folder") },
    },
    (args) => guarded((a: { folder: string }) => storePublish(a), args),
  );

  server.registerTool(
    "fleet_templates",
    {
      title: "Agent templates",
      description: "The agent templates that really ran end to end on Hedera testnet, live from the indexer (the site's Agent templates page): name, what it does, what it pays for and its price per action, what protects you, an example sentence of a rule, the AI model, a live agent's page. Read-only; signs and pays nothing. The example sentence is not advice: the person writes their own rule for fleet_plan.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () => guarded(() => fleetTemplates(walletDeps), {}),
  );

  // I15: the fleet tools get the dialog's exact outcome (declined, invalid, unsupported), so they
  // answer the exact error code; anything but `{ confirmed: true }` signs nothing.
  const fleetContext: FleetToolContext = {
    configDir: deps.config.configDir,
    apiBaseUrl: deps.config.apiBaseUrl,
    fleetHostUrl: deps.config.fleetHostUrl,
    jsonRpcUrls: [...deps.config.jsonRpcUrls],
    mirrorNodeUrl: deps.config.mirrorNodeUrl,
    confirm: (request) => confirmer.confirmAnswer(request),
    // `deployments/hedera-testnet.json`; null until deployed: the writing tools answer `not-supported`.
    deployments: deps.config.deployments,
  };
  registerFleetTools(server, fleetContext);
  return { server, confirmer, fleetContext };
}

/** `ReceiptVotes.vote`, signed by the init wallet (the receipt's payer must be the sender). */
export function viemVoteSender(config: ResolvedConfig): VoteSender {
  return async ({ receiptVotes, signed, rating }) => {
    const wallet = await loadInitWallet(config.configDir);
    const [{ createWalletClient, fallback, http }, { hederaTestnet }, { privateKeyToAccount }] = await Promise.all([import("viem"), import("viem/chains"), import("viem/accounts")]);
    const client = createWalletClient({ account: privateKeyToAccount(wallet.privateKey), chain: hederaTestnet, transport: fallback(config.jsonRpcUrls.map((url) => http(url))) });
    const r: SignedReceipt["receipt"] = signed.receipt;
    const hash = await client.writeContract({
      address: receiptVotes as Hex,
      abi: RECEIPT_VOTES_ABI,
      functionName: "vote",
      args: [
        {
          version: r.version,
          role: r.role,
          skillVersion: r.skillVersion,
          payer: r.payer as Hex,
          amount: BigInt(r.amount),
          payment: r.payment,
          requestHash: r.requestHash as Hex,
          responseHash: r.responseHash as Hex,
          gpuCheckHash: r.gpuCheckHash as Hex,
          timestamp: BigInt(r.timestamp),
          nonce: r.nonce as Hex,
        },
        signed.signature as Hex,
        rating,
      ],
    });
    return { hash };
  };
}

/** The real dependencies, from the config folder. */
export function mcpDepsFromConfig(config: ResolvedConfig): McpDeps {
  const { reads, mirror } = chainReadsFromConfig(config);
  const guard = createFileSpendGuard({ path: configPath(config.configDir, "spend"), caps: config.caps });
  let payer: Promise<PayerHandle> | null = null;
  const getPayer = () => {
    payer ??= (async () => {
      const wallet = await loadInitWallet(config.configDir);
      const signer = await createInitWalletSigner(wallet);
      const account = privateKeyToAccount(wallet.privateKey);
      // Every handle can sign the gateway's credit proof (`x-credit-proof`, required by default).
      return {
        payer: createX402Payer({ signer, guard, payToReads: reads }),
        address: wallet.address,
        accountId: wallet.accountId as string,
        signMessage: (message: string) => account.signMessage({ message }),
      };
    })();
    payer.catch(() => {
      payer = null;
    });
    return payer;
  };
  const mirrorClient = createMirrorNodeClient({ baseUrl: config.mirrorNodeUrl });
  return {
    config,
    reads,
    fetch: globalThis.fetch,
    getPayer,
    guard,
    leaks: createLeakCounter(configPath(config.configDir, "leaks")),
    receipts: createReceiptStore(configPath(config.configDir, "receipts")),
    sendVote: viemVoteSender(config),
    accountInfo: async (idOrAddress) => {
      const account = await mirror.getAccount(idOrAddress);
      return account === null ? null : { account: account.account, balanceTinybars: account.balanceTinybars, tokens: account.tokens };
    },
    timestampOfEvmTx: async (hash) => (await mirrorClient.getContractResult(hash))?.consensusTimestamp ?? null,
    cwd: process.cwd(),
  };
}

/** `<name> mcp`: serves the tools on stdio until the host closes it. Logs go to stderr only. */
export async function runMcpStdio(config: ResolvedConfig): Promise<void> {
  const { server } = createMcpServer(mcpDepsFromConfig(config));
  await server.connect(new StdioServerTransport());
}

