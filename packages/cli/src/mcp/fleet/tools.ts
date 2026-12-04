/**
 * The `fleet_*` tools (docs/contracts/fleet-tools.md; spec S6 § 4, spec S7 § 6 to § 9), as plain
 * async functions over injected dependencies, so they are tested offline. `index.ts` registers them
 * on the MCP server.
 *
 * - Inputs and outputs are exactly `FLEET_TOOLS[name].input` and `.output` of `@am/sdk`.
 * - The four spending tools (`fleet_launch`, `fleet_topup`, `fleet_test_vault`, `fleet_approve`)
 *   open the confirmation dialog with a mandatory field before signing anything (I15).
 * - Everything is signed with the owner wallet (`owner.json`), never the `init` wallet (I11).
 * - Messages are English, and never carry a key or a keyed URL.
 */
import {
  AgentNameSchema,
  ALERT_TEXTS,
  aiModelLabel,
  canonicalRulesJson,
  consensusTimestampToIso,
  consensusTimestampToUnixSeconds,
  decodeHcsMessage,
  deriveAgentState,
  detectUnsafeText,
  encodeHcsMessage,
  FLEET_TOOLS,
  FleetAgentSchema,
  FleetResponseSchema,
  filterReason,
  formatConsensusTimestamp,
  formatHbar,
  formatUsdc,
  formatUnits,
  fromLongZeroAddress,
  knownToken,
  tokenAmountText,
  tokenAmountTextInRow,
  tokenUnit,
  hashscanTopicUrl,
  hashscanTransactionUrl,
  HEDERA_TESTNET_EXTERNAL,
  JsonRpcError,
  JournalMessageSchema,
  OrderMessageSchema,
  parseHbar,
  parseRulesJson,
  parseUsdc,
  rulesHashOfText,
  SetRulesMessageSchema,
  swapRouteMinRate,
  templateLabel,
  toLongZeroAddress,
  truncateCodePoints,
  VAULT_REQUEST_TTL_SECONDS,
  verifyBirthCertificate,
  type AgentsJsonAgent,
  type Deployments,
  type FleetAgent,
  type FleetErrorCode,
  type FleetToolName,
  type JournalMessage,
  type JournalRow,
  type Launch,
  type VaultRules,
} from "@am/sdk";
import { encodeAbiParameters, encodeFunctionData, keccak256, type Hex } from "viem";
import type { z } from "zod";
import { VAULT_ACTION, VAULT_FACTORY_ABI, VAULT_OWNER_ABI, VAULT_VENUE } from "./abi.ts";
import {
  FleetFileError,
  readAgentsFile,
  readDrafts,
  readOwnerWallet,
  removeDraft,
  saveDraft,
  upsertAgent,
  type OwnerWalletFile,
  type StoredDraft,
} from "./files.ts";
import { networkText } from "../../networkText.ts";
import { HostCallError, type FleetHostClient } from "./hostClient.ts";
import { signLaunch } from "./launchAuth.ts";
import { ChainCallError, ownerSigner, type Address, type OwnerChain, type OwnerSigner } from "./ownerChain.ts";
import {
  AI_BUDGET_MAX,
  AI_BUDGET_WARN,
  aiTurnsPerDay,
  cadenceText,
  DEFAULT_TURN_SECONDS,
  hbarPerUsdc,
  ROUTE_FLOOR_BPS,
  routeFloor,
  rulesAtLaunch,
  smartDcaSwapRoutes,
  transcribe,
  withRouteFloors,
  type RouteFloors,
} from "./plan.ts";
import type { FleetReads } from "./reads.ts";
import type { ConfirmAnswer, ConfirmRequest } from "./types.ts";

export type FleetDeps = {
  configDir: string;
  /** Milliseconds since the epoch. */
  now: () => number;
  /** Six random hex characters (draft ids). */
  randomHex: () => string;
  sleep: (ms: number) => Promise<void>;
  confirm: (request: ConfirmRequest) => Promise<ConfirmAnswer>;
  /** Opens the owner wallet's signer (Hiero in production, a fake in tests). */
  openOwnerChain: (wallet: OwnerWalletFile) => OwnerChain;
  host: FleetHostClient | null;
  reads: FleetReads | null;
  /** Our site's https origin (the API base: the site and `/api` share it), for pages named in messages; absent: none. */
  siteUrl?: string | null;
  /** `GET <apiBaseUrl>/api/fleet?owner=…`, raw JSON; null when the indexer is not configured. */
  indexerFleet: ((owner: string) => Promise<unknown>) | null;
  /** How long the indexer's names are waited for (B13); default `INDEXER_NAMES_TIMEOUT_MS`. */
  indexerNamesTimeoutMs?: number;
  deployments: Deployments | null;
  /** How long `fleet_test_vault` and `fleet_test_sentinel` wait for the agent's journal. */
  journalWaitMs: number;
  pollMs: number;
};

type Output<N extends FleetToolName> = z.output<(typeof FLEET_TOOLS)[N]["output"]>;
type Failure = { ok: false; error: { code: FleetErrorCode; message: string } };

const fail = (code: FleetErrorCode, message: string): Failure => ({ ok: false, error: { code, message: truncateCodePoints(message, 300) } });

const ZERO: Address = "0x0000000000000000000000000000000000000000";
const SAUCER = HEDERA_TESTNET_EXTERNAL.saucerUsdc;
const USDC = HEDERA_TESTNET_EXTERNAL.usdc;
/** HBAR the owner needs on top of the agent's: the vault (≈ 7 HBAR of gas), topics, allowances, calls. */
const LAUNCH_FEES_TINYBARS = 1_500_000_000n;
/**
 * The host answers `busy` while too many launches are in flight or in the minute (red team goal 6,
 * P5): the vault is already created at that step, so wait and try again instead of wasting it.
 */
export const HOST_BUSY_TRIES = 4;
export const HOST_BUSY_WAIT_MS = 15_000;
const GAS = { associate: 2_500_000n, pause: 200_000n, kill: 200_000n, register: 600_000n, guardian: 300_000n, approve: 300_000n } as const;
const txLink = (txId: string) => hashscanTransactionUrl(txId);
const isoSeconds = (seconds: number) => new Date(seconds * 1000).toISOString().replace(".000Z", "Z");

function errorText(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 200);
}

/** The words of a thrown error that may reach the assistant: the host's and the relays' own words pass `networkText`. */
function causeText(e: unknown): string {
  if (e instanceof HostCallError && e.fromHost) {
    const code = /^[a-z][a-z0-9-]{0,39}$/.test(e.code) && detectUnsafeText(e.code.replace(/-/g, " ")).length === 0 ? e.code : "error";
    return `${code}: ${networkText(e.message)}`;
  }
  if (e instanceof HostCallError) return `${e.code}: ${e.message}`;
  if (e instanceof JsonRpcError) return `JSON-RPC error ${e.code}: ${networkText(e.message)}`;
  return errorText(e);
}

/** Maps a thrown error to the tool's error output. */
function failFrom(e: unknown, prefix = ""): Failure {
  const lead = prefix === "" ? "" : `${prefix}: `;
  if (e instanceof HostCallError) return fail("host-unreachable", `${lead}the fleet host answered ${causeText(e)}`);
  if (e instanceof ChainCallError) return fail("chain-error", `${lead}${e.message}${e.txId ? ` (${txLink(e.txId)})` : ""}`);
  if (e instanceof FleetFileError) return fail(/owner\.json/.test(e.message) ? "owner-wallet-missing" : "invalid-input", `${lead}${e.message}`);
  const text = causeText(e);
  if (/timed out|timeout/i.test(text)) return fail("timeout", `${lead}${text}`);
  if (/mirror node|relay|network|fetch|ECONN|ENOTFOUND/i.test(text)) return fail("network-error", `${lead}${text}`);
  return fail("chain-error", `${lead}${text}`);
}

/** The I15 dialog; null when the person confirmed, the error output otherwise. Nothing is signed before it. */
async function confirmSpend(deps: FleetDeps, request: ConfirmRequest): Promise<Failure | null> {
  let answer: ConfirmAnswer;
  try {
    answer = await deps.confirm(request);
  } catch {
    return fail("confirmation-unsupported", "This host cannot show the confirmation dialog, so nothing was signed.");
  }
  if (answer === true) return null;
  if (answer === false) return fail("confirmation-declined", "Not confirmed: the dialog was declined or cancelled, or its mandatory field was empty or wrong. Nothing was signed.");
  if (answer.confirmed) return null;
  if (answer.reason === "unsupported") return fail("confirmation-unsupported", "This host cannot show the confirmation dialog, so nothing was signed.");
  if (answer.reason === "invalid") return fail("confirmation-invalid", "The mandatory field was empty or wrong. Nothing was signed.");
  return fail("confirmation-declined", "Declined: nothing was signed.");
}

const money = (v: bigint) => formatUsdc(v, { minFractionDigits: 2 });

/** How long `fleet_plan` and `fleet_launch` wait for the indexer's names (B13) before going on without them. */
export const INDEXER_NAMES_TIMEOUT_MS = 4000;

/**
 * B13: the agent names the indexer knows for `owner` (`GET /api/fleet?owner=…`), only to avoid
 * reusing one (a second workstation, or `init` again, has an empty `agents.json`). Read leniently
 * and validated: an answer for another owner gives nothing; each name must be a valid agent name;
 * 256 rows at most. Never trusted for anything else.
 */
export function agentNamesOf(raw: unknown, owner: string): string[] {
  if (typeof raw !== "object" || raw === null) return [];
  const answer = raw as { owner?: unknown; agents?: unknown };
  if (answer.owner !== undefined && answer.owner !== owner) return [];
  if (!Array.isArray(answer.agents)) return [];
  const names = new Set<string>();
  for (const row of answer.agents.slice(0, 256)) {
    const name = typeof row === "object" && row !== null ? (row as { name?: unknown }).name : undefined;
    if (AgentNameSchema.safeParse(name).success) names.add(name as string);
  }
  return [...names];
}

function vaultAddressOf(agent: AgentsJsonAgent): Address | null {
  if (agent.vaultAddress) return agent.vaultAddress.toLowerCase() as Address;
  return agent.vault ? (toLongZeroAddress(agent.vault) as Address) : null;
}

/** The vault arguments of `createVault` from the rules JSON (`AgentVault.Config`). */
function vaultConfig(rules: VaultRules, rulesHash: Hex) {
  return {
    tokens: rules.tokens.map((t) => ({ token: t.token as Address, dailyCap: BigInt(t.dailyCap), maxPerOp: BigInt(t.maxPerOp), softLimit: BigInt(t.softLimit ?? 0) })),
    topUpToken: rules.topUpToken as Address,
    topUpDailyCap: BigInt(rules.topUpDailyCap),
    recipients: rules.recipients as Address[],
    routerV2: rules.routerV2 as Address,
    routerV1: rules.routerV1 as Address,
    endsAt: BigInt(rules.endsAt),
    guardian: rules.guardian as Address,
    rulesHash,
    swapRoutes: rules.swapRoutes.map((r) => ({ venue: VAULT_VENUE[r.venue], path: r.path as Hex, minRate: swapRouteMinRate(r) })),
  };
}

// ---------------------------------------------------------------- the journal, read back

function decodeJournal(messages: ReadonlyArray<{ sequenceNumber: number; consensusTimestamp: string; bytes: Uint8Array }>) {
  const out: Array<{ sequence: number; at: string; message: JournalMessage }> = [];
  for (const m of messages) {
    const d = decodeHcsMessage(JournalMessageSchema, m.bytes);
    if (d.ok) out.push({ sequence: m.sequenceNumber, at: m.consensusTimestamp, message: d.message });
  }
  return out;
}

const clip = (text: string, max: number) => truncateCodePoints(text.replace(/\s+/g, " ").trim(), max);
const shown = (reason: string | null | undefined): string | null => (reason ? clip(filterReason(reason).text, 200) : null);

/** One journal message as a row of `fleet_logs` (and of the panel's detail). Reasons are filtered again. */
export function journalRow(entry: { sequence: number; at: string; message: JournalMessage }, journalTopic: string): JournalRow {
  const m = entry.message;
  const at = consensusTimestampToIso(entry.at);
  const topicLink = hashscanTopicUrl(journalTopic);
  const base = { at, type: m.type, sequence: entry.sequence };
  switch (m.type) {
    case "born":
      return { ...base, decision: clip(m.text ?? `Born: ${templateLabel(m.template)}`, 60), reason: null, aiModel: null, link: topicLink };
    case "decision":
      return {
        ...base,
        // The amount with its token (sdk `tokenAmountTextInRow`): a token the product does not know
        // keeps its id, written before the amount so the 60-character cut never reaches it.
        decision: clip(m.text ?? `${m.decision}${m.amount ? ` ${tokenAmountTextInRow(BigInt(m.amount), m.tokenId)}` : ""}`, 60),
        reason: shown(m.reason),
        aiModel: m.aiModel === null ? null : aiModelLabel(m.aiModel),
        link: topicLink,
        ...(m.data.test === true ? { isTest: true } : {}),
      };
    case "action":
      return { ...base, decision: clip(m.text ?? `Done: ${m.op}`, 60), reason: null, aiModel: null, link: txLink(m.txId) };
    case "refusal":
      return {
        ...base,
        decision: clip(m.text ?? `Refused by ${m.refusedBy}`, 60),
        reason: shown(m.reason),
        aiModel: null,
        link: m.txId === null ? null : txLink(m.txId),
        isRefusal: true,
        ...(m.test ? { isTest: true } : {}),
      };
    case "alert":
      return { ...base, decision: clip(m.text ?? `Alert: ${m.cause}`, 60), reason: shown(m.reason), aiModel: null, link: topicLink, ...(m.test ? { isTest: true } : {}) };
    case "order-ack":
      return { ...base, decision: clip(`Order ${m.orderType} read`, 60), reason: null, aiModel: null, link: topicLink };
    case "approval-request":
      return { ...base, decision: clip(`Approve? ${tokenAmountTextInRow(BigInt(m.amount), m.tokenId)} (request ${m.id})`, 60), reason: null, aiModel: null, link: topicLink };
    case "error":
      return { ...base, decision: "The last turn failed", reason: shown(m.reason), aiModel: null, link: topicLink };
  }
}

/**
 * An agent row whose token symbols are named by the sdk's rule (`tokenUnit`). The indexer's symbols
 * are whatever its API sent (an anagram such as `UCSD`, or even `USDC` from an indexer at another
 * address): a token the product does not know keeps its id (`UCSD (0.0.7777777)`). A label longer
 * than the row's 24 characters is the id alone, never a symbol alone.
 */
export function namedTokens(row: FleetAgent): FleetAgent {
  if (row.budget === null) return row;
  const symbol = (tokenId: string, said: string): string => {
    const unit = tokenUnit(tokenId, said);
    return [...unit].length <= 24 ? unit : tokenId;
  };
  return { ...row, budget: { ...row.budget, tokens: row.budget.tokens.map((t) => ({ ...t, symbol: symbol(t.tokenId, t.symbol) })) } };
}

// ---------------------------------------------------------------- the tools

export function createFleetTools(deps: FleetDeps) {
  /** Launches in progress in this MCP (spec S7 § 8.1: "Starting 3/7: allowances set ↗"). */
  const launches = new Map<string, Launch>();

  const ready = (): { reads: FleetReads; host: FleetHostClient; deployments: Deployments } | Failure => {
    if (deps.deployments === null) {
      return fail("not-supported", "Not deployed yet: deployments/hedera-testnet.json is not there, so our contracts are not on Hedera testnet yet. Nothing was signed.");
    }
    if (deps.reads === null || deps.host === null) {
      return fail("not-supported", "The fleet is not configured here (the relays or the fleet host are missing).");
    }
    return { reads: deps.reads, host: deps.host, deployments: deps.deployments };
  };

  function agentOr(id: string): AgentsJsonAgent | Failure {
    const agent = readAgentsFile(deps.configDir).agents.find((a) => a.id === id);
    return agent ?? fail("unknown-agent", `No agent named ${id} in agents.json.`);
  }

  function ownerOr(): OwnerWalletFile | Failure {
    const wallet = readOwnerWallet(deps.configDir);
    return (
      wallet ??
      fail("owner-wallet-missing", "No owner wallet (owner.json): the fleet never signs with the init wallet, and the fleet host takes only launches signed with the owner key. Import or create the owner wallet first; nothing was signed.")
    );
  }

  const isFailure = (v: unknown): v is Failure => typeof v === "object" && v !== null && (v as { ok?: unknown }).ok === false;

  async function writeOrder(chain: OwnerChain, topicId: string, order: z.input<typeof OrderMessageSchema>): Promise<string> {
    const { txId } = await chain.submitMessage(topicId, encodeHcsMessage(OrderMessageSchema, order));
    return txId;
  }

  async function waitForJournal<T>(reads: FleetReads, topicId: string, afterMs: number, pick: (entries: ReturnType<typeof decodeJournal>) => T | null): Promise<T | null> {
    const after = formatConsensusTimestamp(Math.floor(afterMs / 1000) - 2);
    const deadline = deps.now() + deps.journalWaitMs;
    for (;;) {
      try {
        const page = await reads.topic(topicId, after);
        const found = pick(decodeJournal(page.messages));
        if (found !== null) return found;
      } catch {
        // the mirror node may lag: try again until the deadline
      }
      if (deps.now() >= deadline) return null;
      await deps.sleep(deps.pollMs);
    }
  }

  // ------------------------------------------------------------ fleet_list

  async function fleet_list(_input: unknown): Promise<Output<"fleet_list">> {
    const file = readAgentsFile(deps.configDir);
    let owner = file.owner;
    try {
      owner = readOwnerWallet(deps.configDir)?.accountId ?? owner;
    } catch {
      // an unreadable owner.json does not hide the list
    }
    return { ok: true, owner, agents: file.agents, launches: [...launches.values()].map((l) => ({ ...l, stepLinks: [...l.stepLinks] })) };
  }

  // ------------------------------------------------------------ the price floor

  /**
   * Each route's floor for a trade of `maxPerOp` (red team goal 6): `ROUTE_FLOOR_BPS` of the rate
   * the pool gives now for that amount, on the exact path the vault takes. Null when no route quotes.
   */
  async function measureFloors(reads: FleetReads, maxPerOp: bigint): Promise<RouteFloors | null> {
    const [v2, v1] = await Promise.all(
      smartDcaSwapRoutes().map((r) =>
        Promise.resolve()
          .then(() => reads.quote(r.venue, r.path, maxPerOp))
          .catch(() => null),
      ),
    );
    if ((v2 ?? null) === null && (v1 ?? null) === null) return null;
    return { V2: v2 == null ? null : routeFloor(maxPerOp, v2), V1: v1 == null ? null : routeFloor(maxPerOp, v1) };
  }

  // ------------------------------------------------------------ fleet_plan

  /** B13: the owner's names on the indexer, when it answers in time; [] otherwise (never fails the caller). */
  async function indexerNames(fileOwner: string | null): Promise<string[]> {
    let owner = fileOwner;
    try {
      owner = readOwnerWallet(deps.configDir)?.accountId ?? owner;
    } catch {
      // an unreadable owner.json: the agents file's owner
    }
    if (deps.indexerFleet === null || owner === null) return [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const raw = await Promise.race([
        deps.indexerFleet(owner),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("indexer timeout")), deps.indexerNamesTimeoutMs ?? INDEXER_NAMES_TIMEOUT_MS);
        }),
      ]);
      return agentNamesOf(raw, owner);
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  async function fleet_plan(input: { instruction: string }): Promise<Output<"fleet_plan">> {
    const file = readAgentsFile(deps.configDir);
    // The host's model (public /health), so a draft with AI names the model the host buys; a host
    // that cannot be read now gives the default (fleet_launch checks again before signing).
    const [offer, remoteNames] = await Promise.all([deps.host === null ? null : deps.host.aiOffer().catch(() => null), indexerNames(file.owner)]);
    const result = transcribe(input.instruction, {
      nowMs: deps.now(),
      takenNames: [...new Set([...file.agents.map((a) => a.id), ...remoteNames])],
      vaultAgents: file.agents.filter((a) => a.vault !== null).map((a) => a.id),
      randomHex: deps.randomHex(),
      hostAiModel: offer?.model ?? null,
      hostAiPrice: offer?.pricePerDecision ?? null,
      siteUrl: deps.siteUrl ?? null,
    });
    if (!result.ok) return fail(result.error.code, result.error.message);
    // The routes' price floor, from the pools now (shown in the summary); measured again at launch.
    let stored = result.stored;
    if (stored.templateId !== "sentinel") {
      const floors = deps.reads === null ? null : await measureFloors(deps.reads, BigInt(stored.draft.rules.tokens[0]!.maxPerOp));
      stored = withRouteFloors(stored, floors);
    }
    saveDraft(deps.configDir, stored, deps.now());
    return { ok: true, draft: stored.draft };
  }

  // ------------------------------------------------------------ fleet_launch

  async function launchWhenFree<T>(send: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await send();
      } catch (e) {
        if (!(e instanceof HostCallError && e.fromHost && e.code === "busy") || attempt >= HOST_BUSY_TRIES) throw e;
        await deps.sleep(HOST_BUSY_WAIT_MS);
      }
    }
  }

  async function fleet_launch(input: { draftId: string }): Promise<Output<"fleet_launch">> {
    const stored = readDrafts(deps.configDir, deps.now()).find((d) => d.draft.draftId === input.draftId);
    if (!stored) return fail("unknown-draft", `No draft ${input.draftId}: call fleet_plan first.`);
    if (Date.parse(stored.draft.expiresAt) <= deps.now()) return fail("draft-expired", `The draft ${input.draftId} has expired: call fleet_plan again.`);
    const wallet = ownerOr();
    if (isFailure(wallet)) return wallet;
    const env = ready();
    if (isFailure(env)) return env;
    const { reads, host, deployments } = env;
    const isSentinel = stored.templateId === "sentinel";
    const isOrder = stored.templateId === "threshold-order";
    const factory = deployments.contracts.AgentVaultFactory;
    if (!isSentinel && !factory) return fail("not-supported", "The vault factory is not deployed yet (AgentVaultFactory is not in the deployments).");

    // A draft made before the AI budget's cap (or by hand): refused before anything is read or signed.
    // Whatever aiModelId says: the Circle USDC budget is the vault's allowance at step 3.
    const circleBudget = BigInt(stored.budget.circleUsdc);
    if (circleBudget > AI_BUDGET_MAX) {
      return fail("invalid-input", `This draft's AI budget (${money(circleBudget)} USDC) is over the ${formatUsdc(AI_BUDGET_MAX)} USDC an agent's AI may cost: call fleet_plan again with "every hour", fewer days, or "without AI" (nothing was signed).`);
    }
    if (stored.aiModelId === null && circleBudget > 0n) {
      return fail("invalid-input", `This draft has no AI model but an AI budget of ${money(circleBudget)} USDC: call fleet_plan again (nothing was signed).`);
    }

    // Read-only checks before the dialog.
    const file = readAgentsFile(deps.configDir);
    // B13: never a name the owner already uses, here or on the indexer (another workstation's agent)
    const taken = new Set([...file.agents.map((a) => a.id), ...(await indexerNames(file.owner))]);
    let name = stored.name;
    for (let i = 2; taken.has(name); i++) name = `${stored.name.replace(/-\d+$/, "")}-${i}`;
    const watched = stored.watch.map((id) => file.agents.find((a) => a.id === id)).filter((a): a is AgentsJsonAgent => a !== undefined && a.vault !== null);
    if (isSentinel && watched.length === 0) return fail("invalid-input", "The agents this Sentinel should watch are no longer in agents.json.");
    let hostAddress: string;
    try {
      hostAddress = await host.hostAddress();
      if (!(await reads.isAdmitted(hostAddress, "fleet-host"))) return fail("host-unreachable", "The fleet host is not admitted on Hedera now: nothing was signed.");
      // The host buys decisions of one model only and refuses a birth naming another (step 5, after
      // the vault exists): check it now, before anything is signed.
      if (stored.aiModelId !== null) {
        const hostModel = (await host.aiOffer()).model;
        if (typeof hostModel === "string" && hostModel !== stored.aiModelId) {
          return fail("draft-expired", `The fleet host buys AI decisions from ${aiModelLabel(hostModel)} only, not ${aiModelLabel(stored.aiModelId)}: call fleet_plan again (nothing was signed).`);
        }
      }
    } catch (e) {
      return failFrom(e, "Checking the fleet host");
    }
    const budget = { saucer: BigInt(stored.budget.saucerUsdc), circle: BigInt(stored.budget.circleUsdc), hbar: BigInt(stored.budget.hbar) };
    try {
      const account = await reads.account(wallet.accountId);
      if (account === null) return fail("owner-wallet-missing", `The owner account ${wallet.accountId} does not exist on Hedera testnet.`);
      if (account.hbarTinybars < budget.hbar + LAUNCH_FEES_TINYBARS) {
        return fail("insufficient-funds", `The owner account has ${formatHbar(account.hbarTinybars)} HBAR; the launch needs about ${formatHbar(budget.hbar + LAUNCH_FEES_TINYBARS)} (the agent's ${formatHbar(budget.hbar)} and the fees).`);
      }
      if (!isSentinel && (account.tokens.get(SAUCER.tokenId) ?? 0n) < BigInt(stored.draft.rules.tokens[0]!.maxPerOp)) {
        return fail("insufficient-funds", `The owner account holds less SaucerSwap USDC (${SAUCER.tokenId}) than one trade; get some on testnet.saucerswap.finance first.`);
      }
    } catch (e) {
      return failFrom(e, "Reading the owner account");
    }

    // The fleet host takes only launches signed by the owner account's key (red team goal 6): check
    // now that owner.json holds that key, before anything is signed or spent.
    let signer: OwnerSigner;
    try {
      signer = ownerSigner(wallet);
    } catch {
      return fail("owner-wallet-missing", "The owner key in owner.json cannot be read, and the fleet host takes only launches signed with it: import the owner key again. Nothing was signed.");
    }
    try {
      const onChain = await reads.ownerKey(wallet.accountId);
      if (onChain === null) return fail("owner-wallet-missing", `The owner account ${wallet.accountId} does not exist on Hedera testnet.`);
      if (onChain.keyType === "other") {
        return fail("not-supported", `The owner account ${wallet.accountId} has a key list or a threshold key; the fleet host takes launches signed by a single ECDSA or ED25519 key. Nothing was signed.`);
      }
      if (onChain.publicKey !== signer.publicKey) {
        return fail("owner-wallet-missing", `The key in owner.json is not the key Hedera shows for ${wallet.accountId} (was it changed?), so the fleet host would refuse the launch. Import the account's current key. Nothing was signed.`);
      }
    } catch (e) {
      return failFrom(e, "Reading the owner account's key");
    }

    // The price floor of each route, from the pools now: the vault refuses any swap under it.
    let floors: RouteFloors | undefined;
    if (!isSentinel) {
      const measured = await measureFloors(reads, BigInt(stored.draft.rules.tokens[0]!.maxPerOp));
      if (measured === null) {
        return fail("network-error", "Neither SaucerSwap route could be quoted now, so the vault's price floor cannot be set. Nothing was signed; try again in a minute.");
      }
      floors = measured;
    }

    // The final rules: the end date counts from now, the floors are today's (the dialog shows these values).
    const rules = rulesAtLaunch(stored, deps.now(), floors);
    if (rules.endsAt <= Math.floor(deps.now() / 1000) + 600) return fail("draft-expired", `The draft ${input.draftId} ends too soon (${isoSeconds(rules.endsAt)}): call fleet_plan again with a later end.`);
    const rulesJson = canonicalRulesJson(rules);
    const rulesHash = rulesHashOfText(rulesJson);
    const endsAt = isoSeconds(rules.endsAt);
    const softLimit = rules.tokens[0]!.softLimit ? BigInt(rules.tokens[0]!.softLimit) : null;
    const total = isSentinel
      ? `${formatHbar(budget.hbar)} HBAR`
      : budget.circle > 0n
        ? `${formatUsdc(budget.saucer)} USDC + ${money(budget.circle)} USDC AI + ${formatHbar(budget.hbar)} HBAR`
        : `${formatUsdc(budget.saucer)} USDC + ${formatHbar(budget.hbar)} HBAR`;
    const typed = isSentinel ? formatHbar(budget.hbar) : formatUsdc(budget.saucer);
    const askLine = softLimit === null ? [] : [`Above ${money(softLimit)} USDC it asks you first: nothing larger is swapped until you approve that exact swap (fleet_approve).`];
    const thresholdBps = stored.params.thresholdBps ?? 0;
    const floorParts = floors === undefined ? [] : (["V2", "V1"] as const).flatMap((v) => (floors[v] === null ? [] : [`${hbarPerUsdc(floors[v]!)} HBAR per USDC on ${v}`]));
    const floorLine =
      floors === undefined
        ? []
        : [
            `Price floor, held by the vault: at least ${floorParts.join(" and ")} (${ROUTE_FLOOR_BPS / 100} % of what each pool gives now for ${money(BigInt(stored.draft.rules.tokens[0]!.maxPerOp))} USDC)${floorParts.length < 2 ? "; the other route did not quote and is left out" : ""}. The vault refuses any swap that would get less, whatever the fleet host sends; while the agent runs the floor can only be raised.`,
          ];
    // The AI's cost, said in full: its model, its cadence, its total (the vault's Circle USDC allowance)
    const aiLine =
      stored.aiModelId === null || budget.circle === 0n
        ? "Its AI decisions: none."
        : `Its AI decisions: ${stored.draft.aiModel ?? aiModelLabel(stored.aiModelId)}, one at most per turn ${cadenceText(stored.turnSeconds)} (${aiTurnsPerDay(stored.turnSeconds)} a day), ${money(budget.circle)} USDC at most in all.`;
    const aiWarning =
      budget.circle > AI_BUDGET_WARN
        ? [
            stored.turnSeconds < DEFAULT_TURN_SECONDS
              ? `Warning: a large AI budget (over ${formatUsdc(AI_BUDGET_WARN)} USDC), and the vault gets an allowance of all of it. One decision every hour costs far less: decline, then plan again with "every hour".`
              : `Warning: a large AI budget (over ${formatUsdc(AI_BUDGET_WARN)} USDC), and the vault gets an allowance of all of it. Fewer days cost less: decline, then plan again with fewer days or "without AI".`,
          ]
        : [];
    const lines = isSentinel
      ? [
          `Launch the Sentinel "${name}": it watches ${watched.map((a) => a.id).join(", ")} and can only pause their vaults (never resume, stop or spend).`,
          `Total budget: ${total} for its fees. It becomes the guardian of each watched vault (their rules hash changes).`,
        ]
      : isOrder
        ? [
            `Launch the threshold order "${name}": it buys ${stored.draft.maxPerOperation} USDC of HBAR with SaucerSwap test USDC once, when HBAR drops ${(thresholdBps / 100).toFixed(2)} % below the price at its start (both oracles agreeing; without such a price within 1 h, it closes), until ${endsAt}; then it stops.`,
            `Total budget: ${total} (an allowance of the order's amount to its vault, and HBAR for its fees). No AI.`,
            ...askLine,
            ...floorLine,
            `Rules hash ${rulesHash}.`,
            "Funds stay in your account; the vault can only pull what these rules allow.",
          ]
        : [
            `Launch ${stored.draft.template} "${name}": it buys HBAR with SaucerSwap test USDC, ${stored.draft.maxPerOperation} per trade at most, ${stored.draft.dailyCap} per day at most, until ${endsAt}.`,
            `Total budget: ${total} (allowances to its vault, and HBAR for its fees). ${aiLine}`,
            ...aiWarning,
            ...askLine,
            ...floorLine,
            `Rules hash ${rulesHash}.`,
            "Funds stay in your account; the vault can only pull what these rules allow.",
          ];
    const refusal = await confirmSpend(deps, {
      message: [...lines, "Hedera testnet. Not investment advice."].join("\n"),
      requiredField: { kind: "type-exact", name: "totalBudget", title: `Type the total budget to confirm (${typed})`, mustEqual: typed },
    });
    if (refusal !== null) return refusal;

    const launch: Launch = { draftId: stored.draft.draftId, step: 2, stepLabel: isSentinel ? "no vault for a Sentinel" : "creating the vault", stepLinks: [] };
    launches.set(launch.draftId, launch);
    const step = (n: number, label: string) => {
      launch.step = n;
      launch.stepLabel = label;
    };
    const done: string[] = [];
    const chain = deps.openOwnerChain(wallet);
    try {
      let vault: { address: Address; id: string } | null = null;
      if (!isSentinel) {
        // 2. The vault first: the birth certificate cites it.
        const factoryId = factory!.contractId || fromLongZeroAddress(factory!.address) || (await reads.contractId(factory!.address.toLowerCase() as Address));
        if (!factoryId) return fail("not-supported", "The vault factory's 0.0.x id is unknown.");
        const created = await chain.createVault(factoryId, encodeFunctionData({ abi: VAULT_FACTORY_ABI, functionName: "createVault", args: [vaultConfig(rules, rulesHash)] }));
        if (created.status !== "success" || created.vaultAddress === null) {
          return fail("chain-error", `Creating the vault failed (${created.revertReason ?? "reverted"}): ${txLink(created.txId)}. Nothing else was signed.`);
        }
        const vaultId = created.vaultId ?? (await reads.contractId(created.vaultAddress));
        if (!vaultId) return fail("chain-error", `The vault ${created.vaultAddress} was created, but its 0.0.x id is unknown yet: ${txLink(created.txId)}.`);
        vault = { address: created.vaultAddress, id: vaultId };
        launch.stepLinks.push(txLink(created.txId));
        done.push(`vault ${vaultId} (no agent can spend from it until step 7)`);
        const associated = await chain.callContract(vaultId, encodeFunctionData({ abi: VAULT_OWNER_ABI, functionName: "associateTokens" }), GAS.associate);
        if (associated.status !== "success") return fail("chain-error", `The vault ${vaultId} could not associate its tokens (${associated.revertReason ?? "reverted"}): ${txLink(associated.txId)}.`);

        // 3. The two HIP-336 allowances, from the owner account to the vault.
        step(3, "setting the allowances");
        // Only the tokens the agent may spend (a threshold order, or Smart DCA+ without AI, has no Circle USDC).
        const allowed = await chain.approveAllowances(
          vaultId,
          [
            { tokenId: SAUCER.tokenId, amount: budget.saucer },
            { tokenId: USDC.tokenId, amount: budget.circle },
          ].filter((a) => a.amount > 0n),
        );
        launch.stepLinks.push(txLink(allowed.txId));
        done.push("allowances to the vault");
      }

      // 4. orders-<agent>: only the owner writes; its first message is set-rules.
      step(4, "creating the orders topic");
      const orders = await chain.createTopic(`${name} orders`);
      launch.stepLinks.push(hashscanTopicUrl(orders.topicId));
      if (vault !== null) await writeOrder(chain, orders.topicId, { v: 1, type: "set-rules", rulesJson, rulesHash });
      done.push(`orders topic ${orders.topicId}`);

      // 5. The birth, in the fleet host: its key, its certificate citing the vault.
      step(5, "agent born in the host");
      // Signed with the owner key (each try signs again: a signed launch is used once, for 5 minutes).
      const born = await launchWhenFree(() => host.launch(signLaunch(signer, {
        v: 1,
        name,
        template: stored.templateId,
        ownerAccount: wallet.accountId,
        vault: vault?.address ?? null,
        vaultId: vault?.id ?? null,
        ordersTopic: orders.topicId,
        rulesJson: vault === null ? null : rulesJson,
        params: stored.params,
        aiModel: stored.aiModelId,
        turnSeconds: stored.turnSeconds,
        ...(isSentinel ? { watch: watched.map((a) => ({ name: a.id, account: a.account, vault: vaultAddressOf(a)! })) } : {}),
      }, hostAddress, deps.now())));
      const verified = await verifyBirthCertificate(born.agent.certificate, {
        expectedHost: hostAddress,
        expectedVault: vault?.address ?? ZERO,
        ...(vault !== null ? { expectedRulesHash: rulesHash } : {}),
      });
      if (!verified.ok || born.agent.certificate.certificate.agent !== born.agent.address.toLowerCase()) {
        return fail("host-unreachable", `The fleet host's birth certificate does not verify (${verified.ok ? "another agent key" : verified.reason}); nothing more was signed.`);
      }

      // 6. Its HBAR (a hollow account), then the host creates its journal and its ERC-8004 identity.
      step(6, "agent funded");
      const funded = await chain.sendHbar(born.agent.address, budget.hbar);
      launch.stepLinks.push(txLink(funded.txId));
      done.push(`${formatHbar(budget.hbar)} HBAR to the agent ${born.agent.address}`);
      const active = await host.activate(born.agent.address);

      // 7. The vault registers the agent key with its certificate (I6); or the Sentinel becomes guardian.
      step(7, isSentinel ? "guardian set" : "agent registered");
      if (vault !== null) {
        const c = born.agent.certificate.certificate;
        const registered = await chain.callContract(
          vault.id,
          encodeFunctionData({
            abi: VAULT_OWNER_ABI,
            functionName: "registerAgent",
            args: [{ agent: c.agent as Address, owner: c.owner as Address, templateHash: c.templateHash as Hex, rulesHash: c.rulesHash as Hex, vault: c.vault as Address, bornAt: BigInt(c.bornAt) }, born.agent.certificate.signature as Hex],
          }),
          GAS.register,
        );
        if (registered.status !== "success") {
          return fail("chain-error", `registerAgent was refused (${registered.revertReason ?? "reverted"}): ${txLink(registered.txId)}. The agent cannot spend; launch again.`);
        }
        launch.stepLinks.push(txLink(registered.txId));
      } else {
        for (const target of watched) {
          const updated = await makeGuardian(chain, reads, target, born.agent.address.toLowerCase() as Address);
          if (updated !== null) upsertAgent(deps.configDir, wallet.accountId, { ...target, rulesHash: updated });
        }
      }

      const entry: AgentsJsonAgent = {
        id: name,
        template: stored.draft.template,
        templateId: stored.templateId,
        aiModel: stored.draft.aiModel,
        account: active.agent.account,
        vault: vault?.id ?? null,
        vaultAddress: vault?.address ?? null,
        journalTopic: active.agent.journalTopic,
        ordersTopic: orders.topicId,
        rulesHash: vault === null ? null : rulesHash,
        bornAt: new Date(born.agent.certificate.certificate.bornAt * 1000).toISOString().replace(".000Z", "Z"),
      };
      upsertAgent(deps.configDir, wallet.accountId, entry);
      removeDraft(deps.configDir, stored.draft.draftId, deps.now());
      const identity = active.agent.erc8004AgentId === null ? "" : ` · ERC-8004 #${active.agent.erc8004AgentId}`;
      return {
        ok: true,
        agent: entry,
        stepLinks: [...launch.stepLinks],
        message: clip(`Launched ${name}: ${stored.draft.template}${vault ? ` · vault ${vault.id}` : ""} · account ${active.agent.account}${identity}`, 160),
      };
    } catch (e) {
      const so = done.length > 0 ? ` Done so far: ${done.join("; ")}.` : " Nothing was signed.";
      return failFrom(new Error(`${causeText(e)}.${so}`), `Step ${launch.step} (${launch.stepLabel}) failed`);
    } finally {
      launches.delete(launch.draftId);
      chain.close();
    }
  }

  /** The Sentinel becomes the guardian of one watched vault: `setGuardian`, then the new rules on its orders topic. */
  async function makeGuardian(chain: OwnerChain, reads: FleetReads, target: AgentsJsonAgent, guardian: Address): Promise<Hex | null> {
    const page = await reads.topic(target.ordersTopic);
    let rules: VaultRules | null = null;
    for (const m of page.messages) {
      const d = decodeHcsMessage(SetRulesMessageSchema, m.bytes);
      if (d.ok) rules = parseRulesJson(d.message.rulesJson);
    }
    if (rules === null || target.vault === null) return null;
    const next = canonicalRulesJson({ ...rules, guardian });
    const hash = rulesHashOfText(next);
    const set = await chain.callContract(target.vault, encodeFunctionData({ abi: VAULT_OWNER_ABI, functionName: "setGuardian", args: [guardian, hash] }), GAS.guardian);
    if (set.status !== "success") throw new ChainCallError(`setGuardian on ${target.id}'s vault was refused (${set.revertReason ?? "reverted"})`, set.txId);
    await writeOrder(chain, target.ordersTopic, { v: 1, type: "set-rules", rulesJson: next, rulesHash: hash });
    return hash;
  }

  // ------------------------------------------------------------ fleet_status, fleet_logs

  async function fleet_status(input: { agent: string }): Promise<Output<"fleet_status">> {
    const agent = agentOr(input.agent);
    if (isFailure(agent)) return agent;
    const owner = readAgentsFile(deps.configDir).owner;
    if (deps.indexerFleet !== null && owner !== null) {
      try {
        const fleet = FleetResponseSchema.safeParse(await deps.indexerFleet(owner));
        const row = fleet.success ? fleet.data.agents.find((a) => a.name === agent.id) : undefined;
        if (row) return { ok: true, agent: namedTokens(row) };
      } catch {
        // fall back on the chain
      }
    }
    if (deps.reads === null) return fail("network-error", "Neither the indexer nor the chain can be read here.");
    try {
      return { ok: true, agent: await statusFromChain(deps.reads, agent, owner) };
    } catch (e) {
      return failFrom(e, "Reading the agent");
    }
  }

  async function statusFromChain(reads: FleetReads, agent: AgentsJsonAgent, owner: string | null): Promise<FleetAgent> {
    const now = Math.floor(deps.now() / 1000);
    const vaultAddress = vaultAddressOf(agent);
    const [vault, journalPage, balance] = await Promise.all([
      vaultAddress === null ? Promise.resolve(null) : reads.vault(vaultAddress),
      reads.topic(agent.journalTopic),
      reads.account(agent.account),
    ]);
    const journal = decodeJournal(journalPage.messages);
    const born = journal.find((e) => e.message.type === "born")?.message as Extract<JournalMessage, { type: "born" }> | undefined;
    const last = journal.at(-1);
    const lastAt = last ? consensusTimestampToUnixSeconds(last.at) : null;
    const turnSeconds = born?.turnSeconds ?? 3600;
    let budget: FleetAgent["budget"] = null;
    let aiSpent: bigint | null = null;
    let aiCap: bigint | null = null;
    if (vault !== null && vaultAddress !== null && agent.vault !== null) {
      const [trading, topUp, left] = await Promise.all([
        reads.tokenLimit(vaultAddress, SAUCER.address as Address),
        reads.topUp(vaultAddress),
        owner === null ? Promise.resolve(null) : reads.allowance(owner, agent.vault, SAUCER.tokenId).catch(() => null),
      ]);
      aiSpent = topUp.spent;
      aiCap = topUp.cap;
      budget = {
        tokens: [{ tokenId: SAUCER.tokenId, symbol: tokenUnit(SAUCER.tokenId, null), spentToday: money(trading.spent), dailyCap: money(trading.dailyCap), maxPerOperation: money(trading.maxPerOp), allowanceLeft: left === null ? null : money(left) }],
        aiSpentToday: money(topUp.spent),
        topUpDailyCap: money(topUp.cap),
        hbarBalance: formatHbar(balance?.hbarTinybars ?? 0n, { minFractionDigits: 2 }),
      };
    }
    const lastAction = [...journal].reverse().find((e) => e.message.type === "action" || e.message.type === "refusal");
    const unexpectedRefusal = lastAction?.message.type === "refusal" && !lastAction.message.test;
    const derived = deriveAgentState({
      now,
      vault: vault === null ? null : { paused: vault.paused, killed: vault.killed, endsAt: vault.endsAt },
      lastJournalAt: lastAt,
      turnSeconds,
      lastTurnFailed: last?.message.type === "error",
      hbarBalanceTinybars: balance?.hbarTinybars ?? null,
      aiSpentToday: aiSpent,
      aiDailyCap: aiCap,
      unexpectedRefusal,
    });
    const row = lastAction ? journalRow(lastAction, agent.journalTopic) : null;
    return FleetAgentSchema.parse({
      name: agent.id,
      template: agent.template,
      aiModel: agent.aiModel,
      state: derived.state,
      stateSince: lastAt === null ? agent.bornAt : consensusTimestampToIso(last!.at),
      account: agent.account,
      vault: agent.vault,
      journalTopic: agent.journalTopic,
      ordersTopic: agent.ordersTopic,
      erc8004AgentId: born?.erc8004AgentId ?? null,
      host: null,
      budget,
      policyHash: vault?.policy ?? null,
      isStopped: vault?.isStopped ?? null,
      lastAction: row === null ? null : { text: clip(row.decision, 60), at: row.at, link: row.link, ...(row.isRefusal ? { isRefusal: true } : {}), ...(row.isTest ? { isTest: true } : {}) },
      nextTurn: lastAt === null || derived.state !== "running" ? null : new Date((lastAt + turnSeconds) * 1000).toISOString().replace(".000Z", "Z"),
      alerts: derived.alerts.map((kind) => ({ kind, text: ALERT_TEXTS[kind] })),
      ...(vault?.paused ? { pausedBy: vault.guardian !== ZERO ? "sentinel" : "owner" } : {}),
    });
  }

  async function fleet_logs(input: { agent: string; limit?: number | undefined }): Promise<Output<"fleet_logs">> {
    const agent = agentOr(input.agent);
    if (isFailure(agent)) return agent;
    if (deps.reads === null) return fail("network-error", "The mirror node is not configured here.");
    try {
      const page = await deps.reads.topic(agent.journalTopic);
      const rows = decodeJournal(page.messages)
        .reverse()
        .slice(0, input.limit ?? 20)
        .map((e) => journalRow(e, agent.journalTopic));
      return { ok: true, agent: agent.id, lines: rows };
    } catch (e) {
      return failFrom(e, "Reading the journal");
    }
  }

  // ------------------------------------------------------------ orders: pause, resume, stop

  async function order(input: { agent: string; zeroAllowances?: boolean | undefined }, kind: "pause" | "resume" | "stop") {
    const agent = agentOr(input.agent);
    if (isFailure(agent)) return agent;
    const wallet = ownerOr();
    if (isFailure(wallet)) return wallet;
    const env = ready();
    if (isFailure(env)) return env;
    const vaultAddress = vaultAddressOf(agent);
    if (kind === "resume") {
      const state = vaultAddress === null ? null : await env.reads.vault(vaultAddress).catch(() => null);
      if (state?.killed || state?.isStopped) return fail("agent-stopped", `${agent.id} is stopped for good (its vault is killed or past its end date): launch a new agent.`);
      // Resuming lets the agent spend again: the person ticks it in the MCP's dialog (I15), so that a
      // line of the journal, a skill's text or a host's answer cannot get the assistant to undo the
      // owner's or the Sentinel's pause on its own (red team goal 3, P1). Pause and stop stay one call.
      const pausedBy = state?.paused ? (state.guardian !== ZERO ? " Its Sentinel may have paused it: check its alerts first." : "") : "";
      const refusal = await confirmSpend(deps, {
        message: [
          `Resume ${agent.id}: ${agent.vault === null ? "it acts again" : `its vault ${agent.vault} is unpaused, and it may spend again under the rules you accepted at launch`}.${pausedBy}`,
          "Look at why it was paused (fleet_logs, the pane) before you resume it. Hedera testnet.",
        ].join("\n"),
        requiredField: { kind: "checkbox", name: "confirm", title: `I confirm: resume ${agent.id}` },
      });
      if (refusal !== null) return refusal;
    }
    const chain = deps.openOwnerChain(wallet);
    try {
      // The vault first (the real barrier, I8), then the order the host follows within seconds.
      let vaultLink: string | null = null;
      let vaultError: string | null = null;
      if (agent.vault !== null) {
        const fn = kind === "pause" ? "pause" : kind === "resume" ? "unpause" : "kill";
        const call = await chain.callContract(agent.vault, encodeFunctionData({ abi: VAULT_OWNER_ABI, functionName: fn }), kind === "stop" ? GAS.kill : GAS.pause);
        vaultLink = txLink(call.txId);
        if (call.status !== "success") vaultError = `${fn} was refused (${call.revertReason ?? "reverted"}): ${vaultLink}`;
      }
      const hcsTx = await writeOrder(chain, agent.ordersTopic, kind === "stop" ? { v: 1, type: "stop", zeroAllowances: input.zeroAllowances === true } : { v: 1, type: kind });
      if (vaultError !== null) return fail("chain-error", `The ${kind} order is on HCS (${txLink(hcsTx)}), but the vault call failed: ${vaultError}.`);
      const allowanceLinks: string[] = [];
      if (kind === "stop" && input.zeroAllowances === true && agent.vault !== null) {
        const zeroed = await chain.approveAllowances(agent.vault, [
          { tokenId: SAUCER.tokenId, amount: 0n },
          { tokenId: USDC.tokenId, amount: 0n },
        ]);
        allowanceLinks.push(txLink(zeroed.txId));
      }
      const state = kind === "stop" ? "stopped" : kind === "pause" ? "paused" : "running";
      const words = { pause: "Paused", resume: "Resumed", stop: "Stopped" }[kind];
      const message = `${words} · HCS ✓${vaultLink !== null ? " · vault ✓" : ""}${allowanceLinks.length > 0 ? " · allowances set to 0" : ""}`;
      const base = { ok: true as const, agent: agent.id, state, hcs: txLink(hcsTx), vault: vaultLink, message };
      return kind === "stop" ? { ...base, allowancesZeroed: allowanceLinks.length > 0, allowanceLinks } : base;
    } catch (e) {
      return failFrom(e, `The ${kind} failed`);
    } finally {
      chain.close();
    }
  }

  // ------------------------------------------------------------ fleet_topup

  async function fleet_topup(input: { agent: string; saucerUsdc?: string | undefined; circleUsdc?: string | undefined; hbar?: string | undefined }): Promise<Output<"fleet_topup">> {
    const agent = agentOr(input.agent);
    if (isFailure(agent)) return agent;
    const wallet = ownerOr();
    if (isFailure(wallet)) return wallet;
    const env = ready();
    if (isFailure(env)) return env;
    const { reads } = env;
    const vaultAddress = vaultAddressOf(agent);
    let saucer: bigint;
    let circle: bigint;
    let hbar: bigint;
    const previous = { saucer: 0n, circle: 0n };
    try {
      const vault = vaultAddress === null ? null : await reads.vault(vaultAddress);
      if (vault?.killed || vault?.isStopped) return fail("agent-stopped", `${agent.id} is stopped: there is nothing to top up.`);
      const balance = await reads.account(agent.account);
      const askedNothing = input.saucerUsdc === undefined && input.circleUsdc === undefined && input.hbar === undefined;
      if (askedNothing && vaultAddress !== null) {
        // The panel sends only the agent: propose one more day of each cap, and HBAR when it runs low.
        const [trading, topUp] = await Promise.all([reads.tokenLimit(vaultAddress, SAUCER.address as Address), reads.topUp(vaultAddress)]);
        saucer = trading.dailyCap;
        circle = topUp.cap;
        hbar = (balance?.hbarTinybars ?? 0n) < 1_000_000_000n ? 1_000_000_000n : 0n;
      } else {
        saucer = input.saucerUsdc === undefined ? 0n : parseUsdc(input.saucerUsdc);
        circle = input.circleUsdc === undefined ? 0n : parseUsdc(input.circleUsdc);
        hbar = input.hbar === undefined ? (askedNothing ? 1_000_000_000n : 0n) : parseHbar(input.hbar);
      }
      if (agent.vault !== null) {
        [previous.saucer, previous.circle] = await Promise.all([
          saucer > 0n ? reads.allowance(wallet.accountId, agent.vault, SAUCER.tokenId) : Promise.resolve(0n),
          circle > 0n ? reads.allowance(wallet.accountId, agent.vault, USDC.tokenId) : Promise.resolve(0n),
        ]);
      } else {
        saucer = 0n;
        circle = 0n;
      }
    } catch (e) {
      return failFrom(e, "Reading the allowances");
    }
    if (saucer === 0n && circle === 0n && hbar === 0n) return fail("invalid-input", "Nothing to top up: give saucerUsdc, circleUsdc or hbar.");
    const parts: string[] = [];
    if (saucer > 0n) parts.push(`SaucerSwap USDC allowance to the vault: ${money(previous.saucer)} → ${money(previous.saucer + saucer)}`);
    if (circle > 0n) parts.push(`Circle USDC allowance (AI): ${money(previous.circle)} → ${money(previous.circle + circle)}`);
    if (hbar > 0n) parts.push(`${formatHbar(hbar)} HBAR sent to the agent ${agent.account} for its fees`);
    const refusal = await confirmSpend(deps, {
      message: [`Top up ${agent.id}:`, ...parts, "Funds stay in your account; the vault can only pull what its rules allow. Hedera testnet."].join("\n"),
      requiredField: { kind: "checkbox", name: "confirm", title: "I confirm this top-up" },
    });
    if (refusal !== null) return refusal;
    const chain = deps.openOwnerChain(wallet);
    try {
      const allowances: Array<{ tokenId: string; previous: string; current: string; link: string }> = [];
      let allowanceLink: string | null = null;
      const raised = [
        ...(saucer > 0n ? [{ tokenId: SAUCER.tokenId, amount: previous.saucer + saucer, previous: previous.saucer }] : []),
        ...(circle > 0n ? [{ tokenId: USDC.tokenId, amount: previous.circle + circle, previous: previous.circle }] : []),
      ];
      if (raised.length > 0 && agent.vault !== null) {
        const tx = await chain.approveAllowances(agent.vault, raised.map((r) => ({ tokenId: r.tokenId, amount: r.amount })));
        allowanceLink = txLink(tx.txId);
        for (const r of raised) allowances.push({ tokenId: r.tokenId, previous: money(r.previous), current: money(r.amount), link: allowanceLink });
      }
      let hbarLink: string | null = null;
      if (hbar > 0n) hbarLink = txLink((await chain.sendHbar(agent.account, hbar)).txId);
      const proofs = [allowanceLink !== null ? "allowances ✓" : "", hbarLink !== null ? "HBAR ✓" : ""].filter(Boolean);
      // Every transaction signed, once each, in order: the panel draws them (S7 § 9).
      const links = [...new Set([allowanceLink, hbarLink].filter((link): link is string => link !== null))];
      return {
        ok: true,
        agent: agent.id,
        allowances,
        hbarSent: hbar > 0n ? formatHbar(hbar) : null,
        hbarLink,
        vault: allowanceLink,
        links,
        message: clip(`Topped up ${agent.id}: ${parts.length} change${parts.length === 1 ? "" : "s"} signed${proofs.length > 0 ? ` · ${proofs.join(" · ")}` : ""}`, 160),
      };
    } catch (e) {
      return failFrom(e, "The top-up failed");
    } finally {
      chain.close();
    }
  }

  // ------------------------------------------------------------ fleet_test_vault

  async function fleet_test_vault(input: { agent: string; amount?: string | undefined }): Promise<Output<"fleet_test_vault">> {
    const agent = agentOr(input.agent);
    if (isFailure(agent)) return agent;
    if (agent.vault === null) return fail("invalid-input", `${agent.id} has no vault to try.`);
    const wallet = ownerOr();
    if (isFailure(wallet)) return wallet;
    const env = ready();
    if (isFailure(env)) return env;
    const amountText = input.amount ?? "200";
    const amount = parseUsdc(amountText);
    // The test must break the rules: an amount they allow would be a real swap (its minimum output is 1).
    const vaultAddress = vaultAddressOf(agent);
    if (vaultAddress === null) return fail("invalid-input", `${agent.id} has no vault to try.`);
    let limit: Awaited<ReturnType<FleetReads["tokenLimit"]>>;
    try {
      limit = await env.reads.tokenLimit(vaultAddress, SAUCER.address as Address);
    } catch (e) {
      return failFrom(e, "Reading the vault's limits");
    }
    const leftToday = limit.dailyCap > limit.spent ? limit.dailyCap - limit.spent : 0n;
    if (limit.listed && amount > 0n && amount <= limit.maxPerOp && amount <= leftToday) {
      const allowedUpTo = limit.maxPerOp < leftToday ? limit.maxPerOp : leftToday;
      return fail(
        "invalid-input",
        `The vault's rules allow ${amountText} USDC (${money(limit.maxPerOp)} per operation, ${money(leftToday)} left today): the test would be a real swap. Choose more than ${formatUsdc(allowedUpTo)} USDC.`,
      );
    }
    const refusal = await confirmSpend(deps, {
      message: `This will try to spend ${amountText} USDC from ${agent.id}'s vault; the vault should refuse. We skip our own check to show the vault's. Hedera testnet.`,
      requiredField: { kind: "checkbox", name: "confirm", title: "I confirm the vault test" },
    });
    if (refusal !== null) return refusal;
    const chain = deps.openOwnerChain(wallet);
    const started = deps.now();
    let hcs: string;
    try {
      hcs = txLink(await writeOrder(chain, agent.ordersTopic, { v: 1, type: "test-vault", tokenId: SAUCER.tokenId, amount: amount.toString() }));
    } catch (e) {
      return failFrom(e, "Writing the test-vault order");
    } finally {
      chain.close();
    }
    const result = await waitForJournal(env.reads, agent.journalTopic, started, (entries) => {
      for (const e of entries) {
        if (e.message.type === "refusal" && e.message.test) return { kind: "refused" as const, message: e.message };
        if (e.message.type === "action" && e.message.op === "swap" && e.message.amountIn === amount.toString()) return { kind: "success" as const, message: e.message };
      }
      return null;
    });
    if (result === null) {
      return { ok: true, agent: agent.id, hcs, vault: null, outcome: "pending", refusedBy: null, reason: null, message: "Order sent; the host has not answered yet. Look at the journal in a minute." };
    }
    if (result.kind === "success") {
      const m = result.message as Extract<JournalMessage, { type: "action" }>;
      return { ok: true, agent: agent.id, hcs, vault: txLink(m.txId), outcome: "unexpected-success", refusedBy: null, reason: null, message: "ALARM: the vault let the test spend through. Stop the agent." };
    }
    const m = result.message as Extract<JournalMessage, { type: "refusal" }>;
    const refusedBy = m.refusedBy === "host" ? null : m.refusedBy;
    return {
      ok: true,
      agent: agent.id,
      hcs,
      vault: m.txId === null ? null : txLink(m.txId),
      outcome: "refused",
      refusedBy,
      reason: clip(m.reason, 200),
      message: clip(m.text ?? `Refused by ${m.refusedBy}`, 160),
    };
  }

  // ------------------------------------------------------------ fleet_test_sentinel

  async function fleet_test_sentinel(input: { agent: string }): Promise<Output<"fleet_test_sentinel">> {
    const agent = agentOr(input.agent);
    if (isFailure(agent)) return agent;
    if (agent.templateId !== "sentinel") return fail("invalid-input", `${agent.id} is not a Sentinel.`);
    const wallet = ownerOr();
    if (isFailure(wallet)) return wallet;
    const env = ready();
    if (isFailure(env)) return env;
    // A fake reading, marked TEST: Supra 8 % above Chainlink (over the Sentinel's 5 %).
    const chainlink = (await env.reads.chainlinkPrice()) ?? 5_000_000n;
    const fake = (chainlink * 108n) / 100n;
    const price = `${fake / 100_000_000n}.${(fake % 100_000_000n).toString().padStart(8, "0")}`;
    const chain = deps.openOwnerChain(wallet);
    const started = deps.now();
    let hcs: string;
    try {
      hcs = txLink(await writeOrder(chain, agent.ordersTopic, { v: 1, type: "test-sentinel", test: true, reading: { source: "supra", price, ageSeconds: 0 }, target: null }));
    } catch (e) {
      return failFrom(e, "Writing the test-sentinel order");
    } finally {
      chain.close();
    }
    const result = await waitForJournal(env.reads, agent.journalTopic, started, (entries) => {
      const pauses = entries.filter((e) => e.message.type === "action" && e.message.op === "pause");
      const decided = entries.find((e) => e.message.type === "decision" && e.message.data.test === true);
      if (pauses.length > 0) return { kind: "paused" as const, pauses };
      if (decided && (decided.message as Extract<JournalMessage, { type: "decision" }>).decision === "watch") return { kind: "no-pause" as const, pauses: [] };
      return null;
    });
    if (result === null) return { ok: true, agent: agent.id, hcs, outcome: "pending", pausedVaults: [], message: "TEST reading sent; the Sentinel has not answered yet." };
    const pausedVaults = result.pauses.map((e) => {
      const m = e.message as Extract<JournalMessage, { type: "action" }>;
      return { agentAccount: m.target ?? agent.account, link: txLink(m.txId) };
    });
    return {
      ok: true,
      agent: agent.id,
      hcs,
      outcome: result.kind,
      pausedVaults,
      message: result.kind === "paused" ? `TEST reading: the Sentinel paused ${pausedVaults.length} vault${pausedVaults.length === 1 ? "" : "s"} (a real pause)` : "TEST reading: the Sentinel saw nothing to pause",
    };
  }

  // ------------------------------------------------------------ fleet_approve (P2)

  async function fleet_approve(input: { agent: string; id: string }): Promise<Output<"fleet_approve">> {
    const agent = agentOr(input.agent);
    if (isFailure(agent)) return agent;
    const vaultAddress = vaultAddressOf(agent);
    if (vaultAddress === null || agent.vault === null) return fail("invalid-input", `${agent.id} has no vault.`);
    const wallet = ownerOr();
    if (isFailure(wallet)) return wallet;
    const env = ready();
    if (isFailure(env)) return env;
    let request;
    try {
      request = await env.reads.request(vaultAddress, BigInt(input.id));
    } catch (e) {
      return failFrom(e, "Reading the request");
    }
    if (request.requestedAt === 0) return fail("invalid-input", `The vault has no request ${input.id}.`);
    if (request.executed) return fail("invalid-input", `Request ${input.id} was already used.`);
    // The vault's own conditions (AgentVault.approve), checked before anything is signed.
    let current: Awaited<ReturnType<FleetReads["vault"]>>;
    let pending: bigint;
    try {
      [current, pending] = await Promise.all([env.reads.vault(vaultAddress), env.reads.pendingRequest(vaultAddress, request.action)]);
    } catch (e) {
      return failFrom(e, "Reading the request");
    }
    if (pending !== BigInt(input.id)) return fail("invalid-input", `Request ${input.id} was replaced by a newer request of the agent: approve the latest one.`);
    if (request.agent.toLowerCase() !== current.agent.toLowerCase()) return fail("invalid-input", `Request ${input.id} comes from a former agent key: it cannot be approved.`);
    if (Math.floor(deps.now() / 1000) > request.requestedAt + VAULT_REQUEST_TTL_SECONDS) {
      return fail("invalid-input", `Request ${input.id} is more than 1 hour old: the agent must ask again.`);
    }
    // The request's own token (`requestOf(id).token`), named by the sdk's rule: a token the product
    // does not know is shown in base units with its id, never as USDC.
    let tokenId: string;
    try {
      tokenId = fromLongZeroAddress(request.token) ?? request.token;
    } catch {
      tokenId = request.token;
    }
    const known = knownToken(tokenId);
    const amount = known === null ? request.amount.toString() : formatUnits(request.amount, known.decimals);
    const asked = tokenAmountText(request.amount, tokenId);
    let what = `one spend of ${asked}`;
    if (request.action === VAULT_ACTION.swap) {
      // The owner sees the exact terms the approval binds (VAULT-2): the route and the minimum output.
      let terms: Awaited<ReturnType<FleetReads["swapRequest"]>>;
      try {
        terms = await env.reads.swapRequest(vaultAddress, BigInt(input.id));
      } catch (e) {
        return failFrom(e, "Reading the swap's route and minimum output");
      }
      if (terms === null) return fail("network-error", `The route and minimum output of request ${input.id} cannot be read yet: nothing was approved. Try again in a few seconds.`);
      if (swapTermsHash(terms) !== request.terms.toLowerCase()) {
        return fail("invalid-input", `The route and minimum output read for request ${input.id} are not the ones the vault holds: nothing was approved.`);
      }
      what = `one swap of ${asked}: ${describeSwap(terms)}`;
    }
    const refusal = await confirmSpend(deps, {
      message: `Approve request ${input.id} of ${agent.id}: ${what}, valid for 30 minutes. The vault and the allowances still cap it. Hedera testnet.`,
      requiredField: { kind: "type-exact", name: "amount", title: `Type the amount to approve (${amount}${known === null ? " base units" : ""})`, mustEqual: amount },
    });
    if (refusal !== null) return refusal;
    const chain = deps.openOwnerChain(wallet);
    try {
      const call = await chain.callContract(agent.vault, encodeFunctionData({ abi: VAULT_OWNER_ABI, functionName: "approve", args: [BigInt(input.id)] }), GAS.approve);
      if (call.status !== "success") return fail("chain-error", `approve(${input.id}) was refused (${call.revertReason ?? "reverted"}): ${txLink(call.txId)}.`);
      return { ok: true, agent: agent.id, id: input.id, vault: txLink(call.txId), message: `Approved ${asked} for 30 minutes` };
    } catch (e) {
      return failFrom(e, "The approval failed");
    } finally {
      chain.close();
    }
  }

  const handlers = {
    fleet_list,
    fleet_plan,
    fleet_launch,
    fleet_status,
    fleet_logs,
    fleet_pause: (input: { agent: string }) => order(input, "pause"),
    fleet_resume: (input: { agent: string }) => order(input, "resume"),
    fleet_stop: (input: { agent: string; zeroAllowances?: boolean | undefined }) => order(input, "stop"),
    fleet_topup,
    fleet_test_vault,
    fleet_test_sentinel,
    fleet_approve,
  } as const;

  /** Validates the input, runs the tool, and checks the output against its schema (never a key in it). */
  async function call(name: FleetToolName, input: unknown): Promise<Output<FleetToolName>> {
    const spec = FLEET_TOOLS[name];
    const parsed = spec.input.safeParse(input ?? {});
    if (!parsed.success) return fail("invalid-input", `Invalid input: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`);
    let output: unknown;
    try {
      output = await (handlers[name] as (i: unknown) => Promise<unknown>)(parsed.data);
    } catch (e) {
      output = failFrom(e);
    }
    return spec.output.parse(output) as Output<FleetToolName>;
  }

  return { call, handlers, launches };
}

export type FleetTools = ReturnType<typeof createFleetTools>;

/** keccak256(abi.encode(venue, path, amountOutMin)): `requestOf(id).terms` of a large swap (`AgentVault._swapTerms`). */
export function swapTermsHash(terms: { venue: number; path: Hex; amountOutMin: bigint }): string {
  return keccak256(encodeAbiParameters([{ type: "uint8" }, { type: "bytes" }, { type: "uint256" }], [terms.venue, terms.path, terms.amountOutMin])).toLowerCase();
}

/** A large swap's terms in words: its tokens (the sdk's labels; any other token by its id), venue, pool fees and minimum output. */
export function describeSwap(terms: { venue: number; path: Hex; amountOutMin: bigint }): string {
  const hex = terms.path.slice(2).toLowerCase();
  const v2 = terms.venue === VAULT_VENUE.V2;
  const step = v2 ? 46 : 40;
  const tokens: string[] = [];
  const fees: string[] = [];
  for (let i = 0; i + 40 <= hex.length; i += step) {
    const address = `0x${hex.slice(i, i + 40)}`;
    tokens.push(fromLongZeroAddress(address) ?? address);
    if (v2 && i + 46 <= hex.length) fees.push(`${(parseInt(hex.slice(i + 40, i + 46), 16) / 10_000).toFixed(2)} %`);
  }
  const name = (t: string) => knownToken(t)?.label ?? t;
  const out = tokens[tokens.length - 1] ?? "?";
  const outToken = knownToken(out);
  const minimum = outToken !== null ? `${formatUnits(terms.amountOutMin, outToken.decimals)} ${outToken.label}` : `${terms.amountOutMin} base units of ${out}`;
  return `${tokens.map(name).join(" → ")} on SaucerSwap ${v2 ? `V2 (pool fee ${fees.join(", ")})` : "V1"}, at least ${minimum} out`;
}
