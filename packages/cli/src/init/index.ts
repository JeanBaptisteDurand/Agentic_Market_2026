/**
 * `<name> init` (spec S3 § 1; ARCHITECTURE F2 step 0, F9 step 0): from an empty terminal to
 * the first call, in under 2 minutes on the fast path.
 *
 * 1. Detect OpenCode and Claude Code (`--version`).
 * 2. The init wallet (capped) and, separately, the owner wallet (the fleet), 0600, never printed.
 * 3. Fast path: our demo credit (counted "funded by us"); wait for the account on the mirror
 *    node; complete the hollow account with a first transaction paid by the wallet.
 * 4. The Circle faucet instructions, with the `0.0.x` (external USDC).
 * 5. The caps; OpenCode in the format of its version (backup, idempotent); the panel module.
 * 6. The proofs: the gateway verified on Hedera, the GPU link, the balance and its provenance.
 * Between 2 and 3, discovery: the machines' URLs from our indexer's `/api/machines` (verified machines,
 * public https URLs only, never over a setting of the person); each is still checked on Hedera before use.
 * `--dry-run` prints the plan, with both OpenCode formats, and writes or sends nothing; it does not
 * run `opencode --version` nor the coding assistant's (those tools create their own folders in the
 * home when they start), and says so.
 */
import { join } from "node:path";
import { BRAND, HEDERA_TESTNET_EXTERNAL, formatUsdc, hashscanAccountUrl, hashscanTransactionUrl, isTransactionId } from "@am/sdk";
import { configPath, envName, type ResolvedConfig } from "../config.ts";
import { createExclusive } from "../secureFile.ts";
import { ensureBridgeToken, ensureWallet, loadInitWallet, readWalletInfo, setWalletAccountId, walletPath } from "../wallets.ts";
import { ASSISTANT_BIN, installCommands, installPanelModule, type PluginInstallResult } from "./claudePlugin.ts";
import { detectVersion, type RunCommand, type Version } from "./exec.ts";
import {
  CIRCLE_FAUCET_URL,
  HEDERA_FAUCET_URL,
  describeBalance,
  funderOf,
  readAccountState,
  requestDemoCredit,
  waitForAccount,
  type AccountState,
  type CompleteAccount,
} from "./funding.ts";
import { MCP_COMMAND_FILE, mcpCommand, writeMcpCommand } from "./mcpCommand.ts";
import { AGENT_NAME, COMMAND_NAMES } from "../opencode/commands.ts";
import { OWNED_ENTRIES_FILE, applyOpenCodePlan, applyEntries, formatFor, openCodeConfigDir, planOpenCode, tokenFileReference, type OpenCodeEntries, type OpenCodePlan } from "./opencode.ts";

export type InitOptions = {
  dryRun?: boolean;
  /** The fast path (default): ask our demo credit service. */
  demoCredit?: boolean;
  configureOpenCode?: boolean;
  installPlugin?: boolean;
  /** How long to wait for the account on the mirror node. */
  waitMs?: number;
};

export type GatewayProof = { verified: boolean; line: string; gpuLine: string };

export type InitDeps = {
  config: ResolvedConfig;
  env: Record<string, string | undefined>;
  run: RunCommand;
  fetch: typeof globalThis.fetch;
  /** Mirror node REST (`/api/v1/...`), null on 404. */
  mirrorGetJson: (path: string) => Promise<unknown | null>;
  completeAccount: CompleteAccount;
  /** Read-only: is the gateway admitted, is its GPU link verified (with the configuration after discovery). */
  checkGateway: (config: ResolvedConfig) => Promise<GatewayProof>;
  /**
   * Discovery (`discovery.ts`): the machines' URLs from our indexer, written to `config.json` where
   * nothing is set (never when `write` is false). Absent: the URLs stay as configured.
   */
  discover?: (config: ResolvedConfig, write: boolean) => Promise<{ config: ResolvedConfig; lines: string[] }>;
  log: (line: string) => void;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
};

export type InitReport = {
  dryRun: boolean;
  opencode: { version: string | null; action: OpenCodePlan["action"] | "skipped" };
  claude: { version: string | null; plugin: PluginInstallResult["status"] | "planned" };
  initWallet: { address: string | null; accountId: string | null; created: boolean };
  ownerWallet: { address: string | null; created: boolean };
  account: { state: "completed" | "already-complete" | "hollow" | "missing" | "planned"; transactionId: string | null };
  demoCredit: "received" | "skipped" | "failed" | "planned";
};

const USDC = HEDERA_TESTNET_EXTERNAL.usdc.tokenId;

export function openCodeEntries(config: ResolvedConfig, env: Record<string, string | undefined>): OpenCodeEntries {
  const dirOverride = env[envName("CONFIG_DIR")];
  return {
    bridgeBaseUrl: `http://127.0.0.1:${config.bridgePort}/v1`,
    // The bridge's local token, by reference to its 0600 file: opencode.json never holds the value.
    apiKey: tokenFileReference(configPath(config.configDir, "bridgeToken")),
    mcpEnvironment: dirOverride ? { [envName("CONFIG_DIR")]: config.configDir } : {},
    mcpCommand: mcpCommand({ env }),
    // The person's entry points in OpenCode: `/sealy…` commands and the `sealy` agent.
    sealy: { apiBaseUrl: config.apiBaseUrl, skillsDir: config.skillsDir, installedDir: configPath(config.configDir, "skills"), model: config.model },
    ownedPath: join(config.configDir, OWNED_ENTRIES_FILE),
  };
}

/** One line naming the commands and the agent `init` writes into OpenCode. */
export const OPENCODE_COMMANDS_LINE = `${COMMAND_NAMES.map((n) => `/${n}`).join(", ")} and the agent "${AGENT_NAME}" (a command or agent of those names that you changed is kept)`;

async function detectTools(deps: InitDeps): Promise<{ opencode: Version | null; claude: Version | null }> {
  const [opencode, claude] = await Promise.all([detectVersion(deps.run, "opencode"), detectVersion(deps.run, ASSISTANT_BIN)]);
  deps.log("Tools");
  deps.log(opencode ? `  OpenCode ${opencode.text} found (config format ${formatFor(opencode)})` : "  OpenCode not found (skipped)");
  deps.log(claude ? `  Claude Code ${claude.text} found` : "  Claude Code not found");
  return { opencode, claude };
}

async function dryRun(deps: InitDeps, options: InitOptions, tools: { opencode: Version | null; claude: Version | null }): Promise<InitReport> {
  const { config, log } = deps;
  log("");
  log("Dry run: nothing is written, nothing is sent.");
  const init = await readWalletInfo(config.configDir, "init").catch(() => null);
  const owner = await readWalletInfo(config.configDir, "owner").catch(() => null);
  log(init ? `  Keep the init wallet ${init.address}` : `  Create the init wallet ${walletPath(config.configDir, "init")} (0600)`);
  log(owner ? `  Keep the owner wallet ${owner.address}` : `  Create the owner wallet ${walletPath(config.configDir, "owner")} (0600), separate from the init wallet`);
  if (deps.discover) {
    const found = await deps.discover(config, false);
    for (const line of found.lines) log(`  ${line}`);
  }
  if (options.demoCredit !== false) log(`  Ask the demo credit service (${config.faucetUrl}) for about 1 HBAR and 0.50 USDC (counted as funded by us)`);
  else log(`  Ask you to get HBAR at ${HEDERA_FAUCET_URL}`);
  log("  Wait for the account on the mirror node, then complete it with a first transaction of 1 tinybar paid by the wallet");
  log(`  Print the Circle faucet steps (${CIRCLE_FAUCET_URL}, with the 0.0.x id)`);
  const entries = openCodeEntries(config, deps.env);
  if (options.configureOpenCode !== false && tools.opencode) {
    const plan = await planOpenCode({ dir: openCodeConfigDir(deps.env, config.home), format: formatFor(tools.opencode), entries });
    log(`  OpenCode ${tools.opencode.text}: ${plan.action} ${plan.path}${plan.action === "update" && plan.backupPath ? ` (backup ${plan.backupPath})` : ""}`);
  } else if (options.configureOpenCode !== false) {
    log(`  OpenCode (if found): its config in ${openCodeConfigDir(deps.env, config.home)}, in the format of its version (both below), with a backup`);
  }
  log("  OpenCode 2.x format:");
  for (const line of JSON.stringify(applyEntries({}, "2.x", entries, { sealy: false }), null, 2).split("\n")) log(`    ${line}`);
  log("  OpenCode 1.x format:");
  for (const line of JSON.stringify(applyEntries({}, "1.x", entries, { sealy: false }), null, 2).split("\n")) log(`    ${line}`);
  log(`  With, in OpenCode: ${OPENCODE_COMMANDS_LINE}`);
  log(`  Write the MCP server command (this CLI by its absolute path, never an npm name) to ${join(config.configDir, MCP_COMMAND_FILE)} (0600), for OpenCode and the Claude Code module:`);
  log(`    ${entries.mcpCommand.join(" ")}`);
  log("  Claude Code module:");
  for (const command of installCommands(config.marketplace)) log(`    ${command.join(" ")}`);
  return {
    dryRun: true,
    opencode: { version: tools.opencode?.text ?? null, action: "skipped" },
    claude: { version: tools.claude?.text ?? null, plugin: "planned" },
    initWallet: { address: init?.address ?? null, accountId: init?.accountId ?? null, created: false },
    ownerWallet: { address: owner?.address ?? null, created: false },
    account: { state: "planned", transactionId: null },
    demoCredit: "planned",
  };
}

/** La commande à taper pour le lanceur : celle que l'installateur a posée (SEALCELL_LAUNCHER), sinon le nom de la CLI. */
export function launcherName(env: Record<string, string | undefined>): string {
  const v = (env[envName("LAUNCHER")] ?? "").trim();
  return v && v.length <= 300 && !/[\u0000-\u001f]/.test(v) ? v : BRAND.name;
}

export async function runInit(deps: InitDeps, options: InitOptions = {}): Promise<InitReport> {
  const { log } = deps;
  // installer-4 and installer-5 (6/12) : le lanceur tel qu'on peut le taper ici (l'installateur passe son chemin complet
  // quand ~/.local/bin n'est pas dans le PATH, le cas d'un macOS neuf), dans chaque conseil ; sinon le nom de la commande
  const run = launcherName(deps.env);
  let config = deps.config;
  const now = deps.now ?? (() => new Date());
  log(`${BRAND.name} init · Hedera testnet only`);
  log("");
  if (options.dryRun) {
    // No version probe in a dry run: `opencode --version` (and the coding assistant's) creates that
    // tool's own folders in the home, and a dry run must leave the home as it was.
    log("Tools");
    log("  Not probed in a dry run (OpenCode and Claude Code create their own folders in your home when they start)");
    return dryRun(deps, options, { opencode: null, claude: null });
  }
  const tools = await detectTools(deps);
  // Before anything is written: a published version that is not exact is refused here (C1).
  const entries = openCodeEntries(config, deps.env);

  // Wallets.
  log("");
  log(`Wallets (${config.configDir}, private to you; keys are never printed)`);
  const init = await ensureWallet(config.configDir, "init", { now });
  const owner = await ensureWallet(config.configDir, "owner", { now });
  await ensureBridgeToken(config.configDir);
  await createExclusive(
    configPath(config.configDir, "settings"),
    `${JSON.stringify({ version: 1, bridgePort: config.bridgePort, caps: { perCall: formatUsdc(config.caps.perCall, { minFractionDigits: 2 }), daily: formatUsdc(config.caps.daily) } }, null, 2)}\n`,
    0o600,
  );
  // The MCP server command for OpenCode and the panel module: this CLI by absolute paths (C1).
  await writeMcpCommand(config.configDir, entries.mcpCommand);
  log(`  Init wallet  ${init.wallet.address}${init.created ? " (new)" : ""}: pays the AI and the skills, under its caps`);
  log(`  Owner wallet ${owner.wallet.address}${owner.created ? " (new)" : ""}: signs your online agents' orders; never the init wallet`);

  // The machines' URLs, from our indexer (only what the person has not set).
  if (deps.discover) {
    log("");
    const found = await deps.discover(config, true);
    for (const line of found.lines) log(line);
    config = found.config;
  }

  // The account: demo credit (fast path), then wait, then complete the hollow account.
  log("");
  log("Hedera account");
  const read = () => readAccountState(deps.mirrorGetJson, init.wallet.address, USDC);
  let state: AccountState | null = await read().catch(() => null);
  let demoCredit: InitReport["demoCredit"] = "skipped";
  let funder: string | null = null;
  if (state === null && options.demoCredit !== false) {
    const credit = await requestDemoCredit(deps.fetch, config.faucetUrl, init.wallet.address);
    if (credit.ok) {
      demoCredit = "received";
      funder = credit.credit.funder ?? null;
      log("  Demo credit requested: about 1 HBAR and 0.50 USDC (counted as funded by us, never as external revenue)");
    } else {
      demoCredit = "failed";
      log(`  Demo credit not available: ${credit.reason}`);
    }
  }
  if (state === null) {
    if (demoCredit !== "received") log(`  Get HBAR for the fees at ${HEDERA_FAUCET_URL} with ${init.wallet.address} (captcha), then run "${run} init" again.`);
    state = await waitForAccount(read, { timeoutMs: demoCredit === "received" ? (options.waitMs ?? 60_000) : 0, ...(deps.sleep ? { sleep: deps.sleep } : {}) });
  }

  let account: InitReport["account"] = { state: "missing", transactionId: null };
  if (state !== null) {
    await setWalletAccountId(config.configDir, "init", state.account);
    log(`  Account ${state.account} on Hedera testnet: ${hashscanAccountUrl(state.account)}`);
    if (!state.hollow) {
      account = { state: "already-complete", transactionId: null };
      log("  Account already complete: it can pay in x402");
    } else {
      const to = funder ?? (await funderOf(deps.mirrorGetJson, state.account).catch(() => null));
      if (to === null) {
        account = { state: "hollow", transactionId: null };
        log(`  The account is hollow and its funder is not known yet: run "${run} init" again in a minute to complete it`);
      } else {
        try {
          const secret = await loadInitWallet(config.configDir);
          const { transactionId } = await deps.completeAccount({ accountId: state.account, privateKey: secret.privateKey, to });
          account = { state: "completed", transactionId };
          log(`  Account completed by its first transaction (1 tinybar)${isTransactionId(transactionId) ? `: ${hashscanTransactionUrl(transactionId)}` : ""}`);
        } catch (error) {
          account = { state: "hollow", transactionId: null };
          log(`  Could not complete the account yet (${error instanceof Error ? error.message.split("\n")[0] : "error"}): run "${run} init" again`);
        }
      }
    }
    log("");
    log("USDC (external, the normal path)");
    log(`  At ${CIRCLE_FAUCET_URL}, choose "Hedera Testnet" and paste ${state.account} (the 0x address is refused), then pass the captcha: 20 USDC every 2 hours.`);
  } else {
    log("  The account does not exist yet on the mirror node.");
  }
  const ownerState = await readAccountState(deps.mirrorGetJson, owner.wallet.address, USDC).catch(() => null);
  if (ownerState !== null) await setWalletAccountId(config.configDir, "owner", ownerState.account);
  else log(`  Owner wallet: fund ${owner.wallet.address} at ${HEDERA_FAUCET_URL} when you launch online agents (or import your owner account with "${run} wallet import-owner").`);

  log("");
  log(`Caps of the init wallet: ${formatUsdc(config.caps.perCall, { minFractionDigits: 2 })} USDC per call (a credit pack counts as one call), ${formatUsdc(config.caps.daily)} USDC per day.`);
  log(`  To buy a GLM-5.3 pack (0.50 USDC), raise the per-call cap yourself: ${run} wallet caps --per-call 0.50`);

  // OpenCode.
  let opencodeAction: InitReport["opencode"]["action"] = "skipped";
  if (options.configureOpenCode !== false && tools.opencode) {
    log("");
    const plan = await planOpenCode({ dir: openCodeConfigDir(deps.env, config.home), format: formatFor(tools.opencode), entries, now: now() });
    await applyOpenCodePlan(plan);
    opencodeAction = plan.action;
    if (plan.action === "manual") {
      log(`OpenCode: ${plan.reason}; add this to ${plan.path} yourself:`);
      for (const line of plan.snippet.split("\n")) log(`  ${line}`);
    } else {
      log(`OpenCode (${plan.format}): ${plan.action === "unchanged" ? "already set" : plan.action === "create" ? "created" : "updated"} ${plan.path}${plan.action === "update" && plan.backupPath ? `, backup ${plan.backupPath}` : ""}`);
      log(`  In OpenCode: ${COMMAND_NAMES.map((n) => `/${n}`).join(", ")} and the agent "${AGENT_NAME}"`);
      if (plan.kept.length > 0) log(`  Kept as you changed them: ${plan.kept.join(", ")}`);
    }
  }

  // The panel module.
  let plugin: PluginInstallResult["status"] = "skipped";
  if (options.installPlugin !== false) {
    log("");
    const result = await installPanelModule(deps.run, { version: tools.claude, marketplace: config.marketplace });
    plugin = result.status;
    for (const line of result.lines) log(line);
  }

  // The proofs.
  log("");
  log("Proofs");
  const proof = await deps.checkGateway(config).catch((): GatewayProof => ({ verified: false, line: "Gateway machine not verified ✗ (check failed)", gpuLine: "GPU link ✗" }));
  log(`  ${proof.line}`);
  log(`  ${proof.gpuLine}`);
  if (state !== null) log(`  Balance: ${describeBalance((await read().catch(() => null)) ?? state, demoCredit === "received")}`);

  log("");
  log("Next");
  log(`  ${run} opencode  OpenCode through the bridge (private AI); starts the bridge when it is not running`);
  log(`  ${run} claude    Claude Code through the bridge; the same`);
  log(`  ${run} up        only the bridge, to keep it running for OpenCode or other tools`);
  log(`  /${BRAND.name}          in Claude Code: the Online agents panel`);
  log(`  /sealy            in OpenCode: what ${BRAND.displayName} is there, and its commands (/sealy-skills, /sealy-agents, /sealy-run, /sealy-proofs)`);
  return {
    dryRun: false,
    opencode: { version: tools.opencode?.text ?? null, action: opencodeAction },
    claude: { version: tools.claude?.text ?? null, plugin },
    initWallet: { address: init.wallet.address, accountId: state?.account ?? null, created: init.created },
    ownerWallet: { address: owner.wallet.address, created: owner.created },
    account,
    demoCredit,
  };
}

