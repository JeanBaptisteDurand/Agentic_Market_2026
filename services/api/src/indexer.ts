/**
 * The indexer (spec S4 § 2): every `refreshMs` (5 to 10 s), it reads what is new on the mirror
 * node and rebuilds an in-memory snapshot that the routes serve as is.
 *
 * - Configured by `deployments/hedera-testnet.json`, re-read at each refresh: when it is absent
 *   or partial, the parts that need a missing contract answer "not deployed yet".
 * - Reads are incremental (contract logs and topics from where they stopped). Lookups that do
 *   not change (an account, a contract id, the topic an account created first) are cached.
 * - Balances and allowances are read every 4th refresh.
 * - A transient mirror-node failure stops the refresh and keeps the last snapshot (its
 *   `updatedAt` then ages, which the panel shows); a problem with one entity is recorded as an
 *   issue and the rest goes on.
 * - Every fleet answer is checked against the `@am/sdk` schemas before it is served.
 */
import {
  AgentDetailSchema,
  FleetAgentSchema,
  JournalMessageSchema,
  LedgerLineMessageSchema,
  OrderMessageSchema,
  TemplateSchema,
  isEntityId,
  swapPathTokenOut,
  toLongZeroAddress,
  verifyBirthCertificate,
  type Deployments,
} from "@am/sdk";
import {
  LogStream,
  OutgoingTransfers,
  TopicStream,
  createdTopics,
  fetchAccount,
  fetchContractId,
  fetchToken,
  isTransient,
  type AccountInfo,
  type CreatedTopic,
  type Mirror,
  type TopicMessage,
} from "./chain.ts";
import { missingForClassification, type PayerRules } from "./classify.ts";
import type { ApiConfig } from "./config.ts";
import {
  NO_ACCOUNTS,
  loadDeployments,
  loadOurAccounts,
  readyContract,
  readyTopic,
  type DeploymentState,
  type OurAccounts,
  type ReadyContract,
} from "./deployments.ts";
import { ABIS, argAddress, argBytes32, byChainOrder, compareTimestamps, type ChainEvent } from "./events.ts";
import { displaySymbol, knownToken, type TokenInfo } from "./format.ts";
import { readServedFile } from "./faucetServed.ts";
import { loadManifestStore, manifestStoreOf, type ManifestStore } from "./manifests.ts";
import {
  ClassificationSchema,
  LedgerAgentSchema,
  LedgerRowSchema,
  MachineSchema,
  SkillDetailSchema,
  SkillListItemSchema,
  type ComponentState,
  type Health,
  type Machine,
  type MachinesResponse,
  type RevenueResponse,
} from "./schemas.ts";
import { mapLimit, messageOf } from "./util.ts";
import { buildFleet, dataSellerTemplate, isVerifiedFleetHost, sentinelOwner, vaultState, type AgentInput, type FleetBuild, type SentinelInput, type VaultInput } from "./views/fleet.ts";
import { buildFaucetGrants, buildLedgers, classificationSummary, keepsLedger, type LedgerBuild } from "./views/ledger.ts";
import { approvedSkillImages, buildMachines } from "./views/machines.ts";
import { buildSkills, type SkillsBuild } from "./views/skills.ts";
import { SettlementAudit } from "./settlementAudit.ts";
import { FOLLOW_MAX_HOPS, FOLLOW_POLL_SECONDS, FOLLOW_POLLS_PER_REFRESH, followFaucetMoney } from "./faucetFollow.ts";

export type Snapshot = {
  updatedAt: string;
  deployments: Deployments;
  machines: MachinesResponse | null;
  skills: SkillsBuild | null;
  ledger: { build: LedgerBuild; revenue: RevenueResponse } | null;
  fleet: FleetBuild | null;
  issues: string[];
  classificationComplete: boolean;
};

export type RefreshReport = { at: string; ok: boolean; durationMs: number; error: string | null };

/** What the routes read; the tests can give a fixed one. */
export type IndexerView = {
  readonly snapshot: Snapshot | null;
  readonly deployment: DeploymentState | null;
  readonly lastRefresh: RefreshReport | null;
  health(): Health;
};

export type IndexerOptions = {
  config: ApiConfig;
  mirror: Mirror;
  /** Milliseconds; injectable for the tests. */
  now?: () => number;
};

/** A Sentinel's orders topic is created at most this long before its birth (a birth not activated in 30 min is dropped). */
const SENTINEL_ORDERS_WINDOW_SECONDS = 1800;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
/** A negative lookup (not found yet) is retried after this long. */
const RETRY_SECONDS = 60;
/** Balances and allowances are read every this many refreshes. */
const SLOW_EVERY = 4;
/** The manifest files are re-read every this many refreshes. */
const MANIFESTS_EVERY = 8;
const PARALLEL = 4;
/** Vaults with an agent (or of a team or demo owner) read every refresh, newest first. */
export const VAULTS_ACTIVE_MAX = 64;
/** Vaults without an agent read per refresh, in rotation. */
export const VAULTS_IDLE_PER_REFRESH = 8;
/** Sentinels (guardians of the vaults read) followed per refresh, those of the newest vaults first. */
export const SENTINELS_MAX = 16;
/** New account lookups for the faucet's served addresses, per refresh. */
const SERVED_LOOKUPS_PER_REFRESH = 32;

type Cached<T> = { value: T; at: number };

export class Indexer implements IndexerView {
  snapshot: Snapshot | null = null;
  deployment: DeploymentState | null = null;
  lastRefresh: RefreshReport | null = null;

  private readonly config: ApiConfig;
  private readonly mirror: Mirror;
  private readonly nowMs: () => number;
  private cycle = 0;
  private running: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  private accounts: OurAccounts = NO_ACCOUNTS;
  private manifests: ManifestStore = manifestStoreOf([]);
  private readonly logStreams = new Map<string, LogStream>();
  private readonly topicStreams = new Map<string, TopicStream>();
  /** A Sentinel's failed orders-topic search: its journal length and candidates when it failed. */
  private readonly sentinelOrdersMiss = new Map<string, string>();
  private readonly accountCache = new Map<string, Cached<AccountInfo | null>>();
  private readonly contractIds = new Map<string, Cached<string | null>>();
  private readonly createdTopicCache = new Map<string, Cached<CreatedTopic[]>>();
  private readonly balances = new Map<string, bigint>();
  private readonly allowances = new Map<string, Map<string, bigint>>();
  private readonly ordersTopicOf = new Map<string, string>();
  private readonly notOrders = new Set<string>();
  private readonly certificates = new Map<string, boolean>();
  private readonly faucetStreams = new Map<string, OutgoingTransfers>();
  /** The settlement audit of the revenue lines (red team goal 5, remains 4). */
  private settlements: SettlementAudit | null = null;
  /** The accounts the faucet's USDC reached, their outgoing USDC read incrementally (remains 5). */
  private readonly grantFollow = new Map<string, FollowEntry>();
  private readonly tokenCache = new Map<string, TokenInfo>();
  private identityRegistryId: Cached<string | null> | null = null;
  /** The refresh cycle at which each vault's logs were last read. */
  private readonly vaultReadAt = new Map<string, number>();
  private readonly lastVault = new Map<string, VaultInput>();
  private readonly lastAgent = new Map<string, AgentInput>();

  constructor(options: IndexerOptions) {
    this.config = options.config;
    this.mirror = options.mirror;
    this.nowMs = options.now ?? (() => Date.now());
  }

  start(): void {
    if (this.timer) return;
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), this.config.refreshMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One refresh at a time: a call during a refresh waits for it. */
  refresh(): Promise<void> {
    if (!this.running) {
      this.running = this.refreshOnce().finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  private async refreshOnce(): Promise<void> {
    const started = this.nowMs();
    try {
      await this.build();
      this.lastRefresh = { at: new Date(started).toISOString(), ok: true, durationMs: Math.round(this.nowMs() - started), error: null };
    } catch (error) {
      this.lastRefresh = {
        at: new Date(started).toISOString(),
        ok: false,
        durationMs: Math.round(this.nowMs() - started),
        error: isTransient(error) ? `the mirror node could not be read: ${messageOf(error)}` : messageOf(error),
      };
    } finally {
      this.cycle++;
    }
  }

  // ---------------------------------------------------------------- one refresh

  private async build(): Promise<void> {
    const deployment = await loadDeployments(this.config.deploymentsFile);
    this.deployment = deployment;
    if (deployment.kind !== "present") {
      this.snapshot = null;
      return;
    }
    const d = deployment.deployments;
    const now = Math.floor(this.nowMs() / 1000);
    const updatedAt = new Date(this.nowMs()).toISOString().replace(/\.\d{3}Z$/, "Z");
    const issues: string[] = [];
    const slow = this.cycle % SLOW_EVERY === 0;

    const accountsState = await loadOurAccounts(this.config.accountsFile);
    this.accounts = accountsState.accounts;
    if (accountsState.kind === "invalid") issues.push(`accounts file ignored: ${accountsState.error}`);
    if (this.cycle % MANIFESTS_EVERY === 0) this.manifests = await loadManifestStore(this.config.manifestDirs);

    const registry = readyContract(d, "EnclaveRegistry");
    const skillRegistry = readyContract(d, "SkillRegistry");
    const receiptVotes = readyContract(d, "ReceiptVotes");
    const factory = readyContract(d, "AgentVaultFactory");
    const machinesTopic = readyTopic(d, "machines");
    const skillsTopic = readyTopic(d, "skills");
    const verifyTopic = readyTopic(d, "verify");

    // 1. Our contracts' events and the platform topics.
    const registryLogs = registry ? await this.pollLogs(registry, "EnclaveRegistry") : null;
    const skillLogs = skillRegistry ? await this.pollLogs(skillRegistry, "SkillRegistry") : null;
    const voteLogs = receiptVotes ? await this.pollLogs(receiptVotes, "ReceiptVotes") : null;
    // Earlier deployments' votes count too (`ReceiptVotes.isUsed` asks the whole chain): each receipt once.
    const previousVotes: ChainEvent[] = [];
    let replacedVoteDeployments = 0;
    if (receiptVotes) {
      for (const id of this.config.previousReceiptVotes) {
        if (id === receiptVotes.contractId) continue;
        const stream = await this.soft(issues, `previous ReceiptVotes ${id}`, () => this.pollLogs({ name: "ReceiptVotes", address: id as `0x${string}`, contractId: id }, "ReceiptVotes"));
        if (stream) {
          previousVotes.push(...stream.events);
          replacedVoteDeployments++;
        }
      }
    }
    const factoryLogs = factory ? await this.pollLogs(factory, "AgentVaultFactory") : null;
    const machinesStream = machinesTopic ? await this.pollTopic(machinesTopic) : null;
    const skillsStream = skillsTopic ? await this.pollTopic(skillsTopic) : null;
    const verifyStream = verifyTopic ? await this.pollTopic(verifyTopic) : null;

    // 2. The machines: their accounts, their ledger topics (the first topic each created), their HBAR.
    const admitted = new Map<string, Set<string>>();
    for (const e of registryLogs?.named("EnclaveAdmitted") ?? []) {
      try {
        const key = argAddress(e, "key");
        const role = typeof e.args.role === "string" ? e.args.role : "";
        admitted.set(key, (admitted.get(key) ?? new Set()).add(role));
      } catch {
        // skipped
      }
    }
    const machineAccounts = new Map<string, AccountInfo | null>();
    const ledgerTopics = new Map<string, string>();
    await mapLimit([...admitted.keys()], PARALLEL, async (key) => {
      const info = await this.soft(issues, `machine ${key}`, () => this.account(key, now));
      machineAccounts.set(key, info ?? null);
      if (!info) return;
      if (slow) await this.soft(issues, `machine ${key}`, () => this.refreshBalance(info.account));
      const roles = admitted.get(key)!;
      if ([...roles].some(keepsLedger)) {
        const topics = await this.soft(issues, `machine ${key}`, () => this.firstTopics(info, now));
        const first = topics?.[0];
        if (first) ledgerTopics.set(key, first.topicId);
      }
    });
    await mapLimit([...ledgerTopics.values()], PARALLEL, (t) => this.soft(issues, `ledger ${t}`, () => this.pollTopic(t)));

    const machines = registry
      ? buildMachines({
          now,
          updatedAt,
          registry,
          events: registryLogs?.events ?? [],
          machinesTopic,
          machinesMessages: this.fromPlatform(machinesStream?.messages ?? [], issues, "machines"),
          accounts: machineAccounts,
          ledgerTopics,
          balances: this.balances,
          skillImages: skillLogs ? approvedSkillImages(skillLogs.events) : null,
        })
      : null;
    if (machines) machines.machines = keepValid(machines.machines, MachineSchema, issues, "machine");

    // 3. The vaults, their agents, journals and orders.
    const { agents, sentinels, agentOwners } =
      factory && factoryLogs
        ? await this.readFleet(factoryLogs.named("VaultCreated"), machines?.machines ?? [], now, slow, issues)
        : { agents: [], sentinels: [], agentOwners: new Map<string, string>() };

    // 4. The faucet's grants (its public USDC transfers) and the revenue classes (I12).
    const usdcTokenId = d.external.usdc.tokenId;
    const grants = new Map<string, { granted: bigint; first: string | null }>();
    /** When each address first got the faucet's USDC (its moves are followed from then). */
    const grantedAt = new Map<string, string>();
    for (const faucet of this.accounts.faucet) {
      const stream = this.faucetStreams.get(faucet) ?? new OutgoingTransfers(faucet, usdcTokenId);
      this.faucetStreams.set(faucet, stream);
      const info = await this.soft(issues, `faucet ${faucet}`, () => this.account(faucet, now));
      await this.soft(issues, `faucet ${faucet}`, () => stream.poll(this.mirror, info?.createdTimestamp ?? null));
      for (const t of stream.transfers) {
        const g = grants.get(t.to) ?? { granted: 0n, first: null };
        grants.set(t.to, { granted: g.granted + t.amount, first: g.first ?? t.transactionId });
        const at = grantedAt.get(t.to);
        if (at === undefined || t.consensusTimestamp < at) grantedAt.set(t.to, t.consensusTimestamp);
      }
    }
    // The faucet's own served list (sent or pending): the grants the mirror node does not show (yet).
    if (this.config.faucetServedFile) {
      const seen = new Set([...this.faucetStreams.values()].flatMap((st) => st.transfers.map((t) => t.transactionId)));
      for (const g of await this.servedGrants(this.config.faucetServedFile, seen, now, issues)) {
        const prev = grants.get(g.account) ?? { granted: 0n, first: null };
        grants.set(g.account, { granted: prev.granted + g.amount, first: prev.first ?? g.txId });
      }
    }
    const ours = new Map<string, string>();
    const add = (list: readonly string[], why: string) => list.forEach((a) => ours.set(a, why));
    add(this.accounts.team, "team");
    add(this.accounts.platform, "platform");
    add(this.accounts.operators, "operator");
    add(this.accounts.verifier, "verifier");
    add(this.accounts.faucet, "faucet");
    add(this.accounts.testAgents, "test agent");
    if (this.config.demoOwner) ours.set(this.config.demoOwner, "demo fleet owner");
    for (const info of machineAccounts.values()) if (info) ours.set(info.account, "our machine");
    // An accepted Sentinel's payments are its owner's, but never in place of a mapping the vaults
    // already gave (an agent registered with a certificate keeps its owner).
    for (const sentinel of sentinels) {
      const mapped = sentinelOwner(sentinel);
      if (mapped && !agentOwners.has(mapped.account)) agentOwners.set(mapped.account, mapped.owner);
    }
    // The faucet's USDC moved on to other accounts counts as funded by us there too (remains 5).
    const demoRunners = new Set(this.accounts.demoRunner);
    const faucetFunded = new Map([...grants].map(([k, v]) => [k, v.granted]));
    const machineAccountSet = new Set([...machineAccounts.values()].flatMap((info) => (info ? [info.account] : [])));
    const moved = await this.followGrants(
      new Map([...grants].map(([k, v]) => [k, { amount: v.granted, from: grantedAt.get(k) ?? null }])),
      (account) => ours.has(account) || demoRunners.has(account),
      (account) => machineAccountSet.has(account),
      usdcTokenId,
      now,
    );
    for (const [account, amount] of moved) faucetFunded.set(account, (faucetFunded.get(account) ?? 0n) + amount);
    const rules: PayerRules = {
      ours,
      demoRunner: demoRunners,
      faucetGrants: faucetFunded,
      agentOwners,
      confirmedExternal: new Set(this.accounts.confirmedExternal.map((c) => c.account)),
    };
    const missing = missingForClassification(this.accounts);

    // 5. The books of the sealed agents.
    let ledger: Snapshot["ledger"] = null;
    if (machines) {
      const sealed = machines.machines.flatMap((m) => {
        if (!m.ledgerTopic || !keepsLedger(m.role)) return [];
        return [{ machine: m, ledgerTopic: m.ledgerTopic, messages: this.topicStreams.get(m.ledgerTopic)?.messages ?? [] }];
      });
      // The settlement audit: each revenue line counts only once the mirror node shows its
      // transaction moving the price from its payer to the machine (a facilitator is not trusted blindly).
      this.settlements ??= new SettlementAudit({ tokenId: usdcTokenId });
      const audit = this.settlements;
      const toAudit = sealed.flatMap((s) =>
        s.messages.flatMap((m) => {
          if (m.payerAccountId !== s.machine.account) return [];
          const p = LedgerLineMessageSchema.safeParse(m.json);
          return p.success && p.data.line.kind === "revenue" ? [{ txId: p.data.line.txId, at: p.data.line.at }] : [];
        }),
      );
      await audit.refresh(this.mirror, toAudit, now);
      const build = buildLedgers(sealed, rules, missing.length === 0, (input) => audit.verdicts({ ...input, now }));
      const refused = build.rows.filter((r) => r.settlement?.status === "refused").length;
      if (refused > 0) issues.push(`settlement audit: ${refused} revenue line${refused === 1 ? "" : "s"} not counted (the mirror node does not show the machine credited with the price)`);
      build.rows = keepValid(build.rows, LedgerRowSchema, issues, "ledger line");
      build.agents = keepValid(build.agents, LedgerAgentSchema, issues, "ledger");
      const classification = ClassificationSchema.parse(
        classificationSummary({
          missing,
          teamAccounts: this.accounts.team.length,
          ourAccounts: ours.size,
          faucetAccounts: this.accounts.faucet.length,
          demoRunnerAccounts: this.accounts.demoRunner.length,
          faucetServed: grants.size,
          confirmedExternal: this.accounts.confirmedExternal,
        }),
      );
      ledger = {
        build,
        revenue: {
          updatedAt,
          source: "indexer",
          tokenId: usdcTokenId,
          totals: build.revenue.totals,
          classification,
          agents: build.revenue.agents,
          faucetGrants: buildFaucetGrants(
            [...grants].map(([account, g]) => ({ account, granted: g.granted, firstTransactionId: g.first })),
            build.classified,
          ),
        },
      };
    }
    const rowsByTopic = new Map<string, NonNullable<typeof ledger>["build"]["rows"]>();
    for (const row of ledger?.build.rows ?? []) rowsByTopic.set(row.ledgerTopic, [...(rowsByTopic.get(row.ledgerTopic) ?? []), row]);

    // 6. The store.
    let skills: SkillsBuild | null = null;
    if (skillRegistry && skillLogs) {
      const creators = new Map<string, string | null>();
      for (const e of skillLogs.named("SkillPublished")) {
        try {
          const creator = argAddress(e, "creator");
          if (creators.has(creator)) continue;
          const info = await this.soft(issues, `creator ${creator}`, () => this.account(creator, now));
          creators.set(creator, info?.account ?? null);
        } catch {
          // skipped
        }
      }
      skills = buildSkills({
        updatedAt,
        registry: skillRegistry,
        registryEvents: skillLogs.events,
        voteEvents: oncePerReceipt([...previousVotes, ...(voteLogs?.events ?? [])]),
        verifyMessages: verifyStream?.messages ?? [],
        skillsMessages: skillsStream?.messages ?? [],
        machines: machines?.machines ?? [],
        rowsByTopic,
        creatorAccounts: creators,
        ours,
        classificationComplete: missing.length === 0,
        manifests: this.manifests,
        replacedVoteDeployments,
      });
      skills.list.skills = keepValid(skills.list.skills, SkillListItemSchema, issues, "skill");
      for (const [id, detail] of skills.details) if (!SkillDetailSchema.safeParse(detail).success) skills.details.delete(id);
    }

    // 7. The fleet.
    let fleet: FleetBuild | null = null;
    if (factory) {
      if (this.identityRegistryId === null || (this.identityRegistryId.value === null && now - this.identityRegistryId.at > RETRY_SECONDS)) {
        const id = await this.soft(issues, "the ERC-8004 identity registry", () => fetchContractId(this.mirror, d.external.erc8004.identity));
        this.identityRegistryId = { value: id ?? null, at: now };
      }
      const gateway = machines?.machines.find((m) => m.role === "inference" && m.ledgerTopic);
      await this.prefetchTokens(agents, issues);
      fleet = buildFleet({
        now,
        updatedAt,
        agents,
        sentinels,
        machines: machines?.machines ?? [],
        tokens: (tokenId) => this.tokenInfo(tokenId),
        identityRegistryId: this.identityRegistryId.value,
        siteUrl: this.config.siteUrl,
        gatewayRows: gateway?.ledgerTopic ? (rowsByTopic.get(gateway.ledgerTopic) ?? []) : [],
        dataSeller: dataSellerTemplate(ledger?.build.agents ?? []),
      });
      issues.push(...fleet.issues);
      for (const f of fleet.fleets.values()) {
        f.agents = f.agents.filter((agent) => {
          const ok = FleetAgentSchema.safeParse(agent).success && AgentDetailSchema.safeParse(fleet!.details.get(`${f.owner}/${agent.name}`)).success;
          if (!ok) {
            issues.push(`agent ${agent.name} of ${f.owner} skipped: its data does not fit the fleet API format`);
            fleet!.details.delete(`${f.owner}/${agent.name}`);
          }
          return ok;
        });
      }
      fleet.templates.templates = fleet.templates.templates.filter((t) => TemplateSchema.safeParse(t).success);
    }

    this.snapshot = {
      updatedAt,
      deployments: d,
      machines,
      skills,
      ledger,
      fleet,
      issues: [...new Set(issues)].slice(0, 50),
      classificationComplete: missing.length === 0,
    };
  }

  // ---------------------------------------------------------------- the fleet's public data

  /**
   * The vaults and their current agents, and `agentOwners`: every agent a vault ever registered
   * (its `AgentRegistered` events, whatever its current agent) → the vault owner's account. A
   * replaced or removed agent's past payments stay its owner's (I12).
   *
   * Anyone can create a vault, so the work per refresh is bounded: the vaults with an agent (or
   * of a team or demo owner) are read every refresh, up to `VAULTS_ACTIVE_MAX`, the team's and the
   * demo owner's first, then newest first;
   * the others, which show nothing until an agent is registered, are read `VAULTS_IDLE_PER_REFRESH`
   * at a time, never-read first, then the least recently read. A transient failure on one vault
   * or one agent keeps its last read and is recorded as an issue.
   */
  private async readFleet(
    created: readonly ChainEvent[],
    machines: readonly Machine[],
    now: number,
    slow: boolean,
    issues: string[],
  ): Promise<{ agents: AgentInput[]; sentinels: SentinelInput[]; agentOwners: Map<string, string> }> {
    const all = created.flatMap((e) => {
      try {
        return [{ e, address: argAddress(e, "vault"), owner: argAddress(e, "owner") }];
      } catch {
        return [];
      }
    });
    const priorityOwners = await this.priorityOwnerAddresses(now, issues);
    const hasAgent = (address: string) => this.vaultStream(address)?.events.some((ev) => ev.name === "AgentRegistered") ?? false;
    // The team's and the demo owner's vaults first, then the others, each newest first: the demo
    // fleet is read at every refresh however many agents others register (docs/load.md: past the
    // cap, the oldest agents were read once every few refreshes and dropped out in between).
    const withAgent = all.filter((v) => hasAgent(v.address) || priorityOwners.has(v.owner)).reverse();
    const activeAll = [...withAgent.filter((v) => priorityOwners.has(v.owner)), ...withAgent.filter((v) => !priorityOwners.has(v.owner))];
    if (activeAll.length > VAULTS_ACTIVE_MAX) issues.push(`${activeAll.length} vaults have an agent: only the newest ${VAULTS_ACTIVE_MAX} are read (the team's and the demo owner's first)`);
    const active = activeAll.slice(0, VAULTS_ACTIVE_MAX);
    const activeSet = new Set(active.map((v) => v.address));
    const idle = all
      .map((v, i) => ({ v, i }))
      .filter(({ v }) => !activeSet.has(v.address))
      .sort((x, y) => (this.vaultReadAt.get(x.v.address) ?? -1) - (this.vaultReadAt.get(y.v.address) ?? -1) || y.i - x.i)
      .slice(0, VAULTS_IDLE_PER_REFRESH)
      .map(({ v }) => v);

    const vaults = await mapLimit([...active, ...idle], PARALLEL, async ({ e, address, owner }): Promise<VaultInput | null> => {
      const read = await this.entity(issues, `vault ${address}`, async () => {
        const contractId = await this.contractId(address, now);
        const ownerInfo = await this.account(owner, now);
        // Keyed by the address, which the mirror node accepts as well as the 0.0.x id.
        const stream = await this.pollLogs({ name: "AgentVault", address, contractId: address }, "AgentVault");
        this.vaultReadAt.set(address, this.cycle);
        let allowances = this.allowances.get(address) ?? null;
        const registered = stream.events.some((ev) => ev.name === "AgentRegistered");
        if (slow && registered && ownerInfo && contractId) {
          const list = await this.mirror.getTokenAllowances(ownerInfo.account, { spenderId: contractId });
          allowances = new Map(list.map((x) => [x.tokenId, x.amount]));
          this.allowances.set(address, allowances);
        }
        const input: VaultInput = { address, contractId, owner, ownerAccount: ownerInfo?.account ?? null, created: e, events: stream.events, allowances };
        this.lastVault.set(address, input);
        return input;
      });
      // A transient failure: its last read, if any.
      return read.ok ? read.value : (this.lastVault.get(address) ?? null);
    });

    const known = vaults.filter((v): v is VaultInput => v !== null);
    // Every vault read so far (not only this refresh's), so that no agent ever drops out of I12.
    const everRead = all.flatMap((v) => {
      const last = this.lastVault.get(v.address);
      return last ? [last] : [];
    });
    const agentOwners = new Map<string, string>();
    // Its agents: their payments are the owner's. Only `AgentRegistered` (it needs a host's
    // certificate naming this vault and owner); never `GuardianSet`, which an owner may point at
    // any address: an accepted Sentinel is mapped later, from its checked certificate.
    const everRegistered = everRead
      .flatMap((vault) =>
        vault.ownerAccount === null
          ? []
          : vault.events.flatMap((e) => {
              if (e.name !== "AgentRegistered") return [];
              try {
                const agent = argAddress(e, "agent");
                return agent === ZERO_ADDRESS ? [] : [{ e, agent, owner: vault.ownerAccount! }];
              } catch {
                return [];
              }
            }),
      )
      .sort((x, y) => byChainOrder(x.e, y.e));
    const resolved = await mapLimit(everRegistered, PARALLEL, async ({ agent, owner }) => {
      const info = await this.soft(issues, `agent ${agent}`, () => this.account(agent, now));
      return info ? { account: info.account, owner } : null;
    });
    // In chain order; the first vault to register a key keeps it (a host certifies one vault per key).
    for (const r of resolved) if (r && !agentOwners.has(r.account)) agentOwners.set(r.account, r.owner);

    const inputs = await mapLimit(
      known,
      PARALLEL,
      async (vault): Promise<AgentInput | null> => {
        const state = vaultState(vault);
        if (!state.agent) return null;
        const agent = state.agent;
        const read = await this.entity(issues, `the agent of vault ${vault.contractId ?? vault.address}`, async (): Promise<AgentInput> => {
          const info = await this.account(agent.address, now);
          if (!info) return { vault, account: null, journalTopic: null, journal: [], ordersTopic: null, orders: [], hbarTinybars: null, certificateOk: null };
          if (slow || !this.balances.has(info.account)) await this.refreshBalance(info.account);
          // Its journal: the first topic it created (its first transaction, spec S6 § 1).
          const journalTopic = (await this.firstTopics(info, now))[0]?.topicId ?? null;
          const journal = journalTopic ? (await this.pollTopic(journalTopic)).messages : [];
          const bornJson = journal[0]?.json;
          const born = JournalMessageSchema.safeParse(bornJson);
          let certificateOk: boolean | null = null;
          if (born.success && born.data.type === "born" && journalTopic) {
            const cached = this.certificates.get(journalTopic);
            if (cached !== undefined) certificateOk = cached;
            else {
              const check = await verifyBirthCertificate(born.data.certificate, { expectedHost: agent.host, expectedVault: vault.address });
              certificateOk = check.ok && check.certificate.agent === agent.address;
              this.certificates.set(journalTopic, certificateOk);
            }
          }
          // The orders topic the born names (sdk `born.ordersTopic`); older borns do not: then it is searched.
          const named = born.success && born.data.type === "born" ? (born.data.ordersTopic ?? null) : null;
          const ordersTopic = await this.ordersTopic(vault, named, now);
          const orders = ordersTopic ? (await this.pollTopic(ordersTopic)).messages : [];
          const input: AgentInput = {
            vault,
            account: info.account,
            journalTopic,
            journal,
            ordersTopic,
            orders,
            hbarTinybars: this.balances.get(info.account) ?? null,
            certificateOk,
          };
          this.lastAgent.set(`${vault.address}/${agent.address}`, input);
          return input;
        });
        if (read.ok) return read.value;
        // A transient failure: its last read (same vault, same agent), if any.
        const last = this.lastAgent.get(`${vault.address}/${agent.address}`);
        return last ? { ...last, vault } : null;
      },
    );
    const sentinels = await this.readSentinels(known, machines, now, slow, issues);
    return { agents: inputs.filter((x): x is AgentInput => x !== null), sentinels, agentOwners };
  }

  /**
   * The Sentinels: each non-zero guardian of the vaults read (`GuardianSet`, the newest vaults
   * first, `SENTINELS_MAX` at most), with its journal (the first topic it created), its birth
   * certificate checked (signed by the host it names, vault = the zero address), its HBAR, and
   * its orders topic (`sentinelOrdersTopic`), searched only when the host it names is a verified
   * fleet host (anyone can sign a certificate with a key of their own).
   */
  private async readSentinels(vaults: readonly VaultInput[], machines: readonly Machine[], now: number, slow: boolean, issues: string[]): Promise<SentinelInput[]> {
    const watched = new Map<`0x${string}`, VaultInput[]>();
    for (const vault of vaults) {
      const guardian = vaultState(vault).guardian;
      if (guardian) watched.set(guardian, [...(watched.get(guardian) ?? []), vault]);
    }
    if (watched.size > SENTINELS_MAX) issues.push(`${watched.size} vaults' guardians: only ${SENTINELS_MAX} are followed`);
    const guardians = [...watched.keys()].slice(0, SENTINELS_MAX);
    const read = await mapLimit(guardians, PARALLEL, async (address): Promise<SentinelInput | null> => {
      const result = await this.entity(issues, `the Sentinel ${address}`, async (): Promise<SentinelInput> => {
        const base: SentinelInput = { address, account: null, journalTopic: null, journal: [], ordersTopic: null, hbarTinybars: null, certificateOk: null, watched: watched.get(address)! };
        const info = await this.account(address, now);
        if (!info) return base;
        if (slow || !this.balances.has(info.account)) await this.refreshBalance(info.account);
        const journalTopic = (await this.firstTopics(info, now))[0]?.topicId ?? null;
        const journal = journalTopic ? (await this.pollTopic(journalTopic)).messages : [];
        const first = journal[0];
        const born = JournalMessageSchema.safeParse(first?.json);
        let certificateOk: boolean | null = null;
        let ordersTopic: string | null = null;
        if (born.success && born.data.type === "born" && journalTopic && first) {
          const cached = this.certificates.get(journalTopic);
          if (cached !== undefined) certificateOk = cached;
          else {
            const check = await verifyBirthCertificate(born.data.certificate, { expectedVault: ZERO_ADDRESS });
            certificateOk = check.ok && check.certificate.agent === address;
            this.certificates.set(journalTopic, certificateOk);
          }
          if (certificateOk) {
            const known = this.ordersTopicOf.get(address) ?? null;
            if (known) ordersTopic = known;
            else if (isVerifiedFleetHost(machines, born.data.certificate.host)) {
              ordersTopic = born.data.ordersTopic
                ? await this.namedSentinelOrdersTopic(address, born.data.ordersTopic, journal)
                : await this.sentinelOrdersTopic(address, born.data.certificate.certificate, first.consensusTimestamp, journal, now);
            } else issues.push(`the Sentinel ${info.account}: the host its certificate names is not a verified fleet host`);
          }
        }
        return { ...base, account: info.account, journalTopic, journal, ordersTopic, hbarTinybars: this.balances.get(info.account) ?? null, certificateOk };
      });
      return result.ok ? result.value : null;
    });
    return read.filter((x): x is SentinelInput => x !== null);
  }

  /**
   * A Sentinel's `orders-<agent>` topic. `fleet_launch` creates it (owner-paid, step 4) just
   * before the birth (step 5), and writes no `set-rules` on it; its `born` does not name it. So:
   * among the topics the owner created in the 30 minutes before the certificate's `bornAt` and
   * before the journal's `born`, not another agent's orders topic and not starting with
   * `set-rules`, the newest one whose messages match every `order-ack` the Sentinel journaled
   * (same sequence, same order type).
   */
  private async sentinelOrdersTopic(
    address: string,
    certificate: { owner: string; bornAt: number },
    bornTimestamp: string,
    journal: readonly TopicMessage[],
    now: number,
  ): Promise<string | null> {
    const known = this.ordersTopicOf.get(address);
    if (known) return known;
    const owner = await this.account(certificate.owner, now);
    if (!owner) return null;
    const from = `${Math.max(0, certificate.bornAt - SENTINEL_ORDERS_WINDOW_SECONDS)}.000000000`;
    const key = `${owner.account}@${from}`;
    let cached = this.createdTopicCache.get(key);
    if (!cached || now - cached.at > RETRY_SECONDS) {
      cached = { value: await createdTopics(this.mirror, owner.account, from, { limit: 25 }), at: now };
      this.createdTopicCache.set(key, cached);
    }
    const taken = new Set(this.ordersTopicOf.values());
    const candidates = cached.value.filter((t) => compareTimestamps(t.consensusTimestamp, bornTimestamp) < 0 && !taken.has(t.topicId)).reverse();
    // A failed search is not redone until the journal or the candidates change.
    const attempt = `${journal.length}|${candidates.map((t) => t.topicId).join(",")}`;
    if (this.sentinelOrdersMiss.get(address) === attempt) return null;
    for (const candidate of candidates) {
      // One page per candidate (an orders topic is short); a rejected topic's messages are not kept.
      const kept = this.topicStreams.has(candidate.topicId);
      const matches = await this.sentinelOrdersMatch(candidate.topicId, journal);
      if (!matches) {
        if (!kept) this.topicStreams.delete(candidate.topicId);
        continue;
      }
      this.ordersTopicOf.set(address, candidate.topicId);
      this.sentinelOrdersMiss.delete(address);
      return candidate.topicId;
    }
    this.sentinelOrdersMiss.set(address, attempt);
    return null;
  }

  /**
   * True when a topic can be a Sentinel's orders: it does not start with `set-rules` (a vault
   * agent's), and its messages match every `order-ack` the Sentinel journaled (same sequence,
   * same order type).
   */
  private async sentinelOrdersMatch(topicId: string, journal: readonly TopicMessage[]): Promise<boolean> {
    const acks = journal.flatMap((m) => {
      const p = JournalMessageSchema.safeParse(m.json);
      return p.success && p.data.type === "order-ack" ? [p.data] : [];
    });
    const messages = (await this.pollTopic(topicId, 1)).messages;
    const firstOrder = OrderMessageSchema.safeParse(messages[0]?.json);
    return (
      !(firstOrder.success && firstOrder.data.type === "set-rules") &&
      acks.every((ack) => {
        const order = OrderMessageSchema.safeParse(messages.find((m) => m.sequenceNumber === ack.orderSequence)?.json);
        return order.success && order.data.type === ack.orderType;
      })
    );
  }

  /** The orders topic a Sentinel's `born` names: taken when free and matching its acks; never searched instead. */
  private async namedSentinelOrdersTopic(address: string, named: string, journal: readonly TopicMessage[]): Promise<string | null> {
    const taken = new Set(this.ordersTopicOf.values());
    if (taken.has(named) || !(await this.sentinelOrdersMatch(named, journal))) return null;
    this.ordersTopicOf.set(address, named);
    return named;
  }

  /**
   * The `orders-<agent>` topic of a vault: the one the `born` message names, if it does (then
   * nothing is guessed: not visible yet, or not starting with this vault's `set-rules`, it is not
   * found yet); else the
   * first topic its owner created after the vault whose first message is `set-rules` with the
   * vault's rules hash (step 4 of `fleet_launch`, spec S6 § 4), not already taken by another vault.
   */
  private async ordersTopic(vault: VaultInput, hint: string | null, now: number): Promise<string | null> {
    const known = this.ordersTopicOf.get(vault.address);
    if (known) return known;
    let initialHash: string | null = null;
    try {
      initialHash = argBytes32(vault.created, "rulesHash");
    } catch {
      return null;
    }
    const isOrders = async (topicId: string): Promise<"yes" | "no" | "empty"> => {
      const first = (await this.pollTopic(topicId)).messages[0];
      if (!first) return "empty";
      const p = OrderMessageSchema.safeParse(first.json);
      return p.success && p.data.type === "set-rules" && p.data.rulesHash === initialHash ? "yes" : "no";
    };
    const taken = new Set(this.ordersTopicOf.values());
    if (hint) {
      if (taken.has(hint) || (await isOrders(hint)) !== "yes") return null;
      this.ordersTopicOf.set(vault.address, hint);
      return hint;
    }
    const ownerInfo = vault.ownerAccount ? await this.account(vault.ownerAccount, now) : null;
    if (!ownerInfo) return null;
    const key = `${ownerInfo.account}@${vault.created.timestamp}`;
    let cached = this.createdTopicCache.get(key);
    if (!cached || now - cached.at > RETRY_SECONDS) {
      cached = { value: await createdTopics(this.mirror, ownerInfo.account, vault.created.timestamp, { limit: 25 }), at: now };
      this.createdTopicCache.set(key, cached);
    }
    for (const candidate of cached.value) {
      if (taken.has(candidate.topicId) || this.notOrders.has(candidate.topicId)) continue;
      const verdict = await isOrders(candidate.topicId);
      if (verdict === "yes") {
        this.ordersTopicOf.set(vault.address, candidate.topicId);
        return candidate.topicId;
      }
      if (verdict === "no") this.notOrders.add(candidate.topicId);
    }
    return null;
  }

  // ---------------------------------------------------------------- cached lookups

  private async pollLogs(contract: Pick<ReadyContract, "address" | "contractId"> & { name: string }, abi: keyof typeof ABIS): Promise<LogStream> {
    const key = `${abi}:${contract.contractId}`;
    let stream = this.logStreams.get(key);
    if (!stream) {
      stream = new LogStream(contract.contractId, ABIS[abi]);
      this.logStreams.set(key, stream);
    }
    await stream.poll(this.mirror);
    return stream;
  }

  private async pollTopic(topicId: string, maxPages?: number): Promise<TopicStream> {
    let stream = this.topicStreams.get(topicId);
    if (!stream) {
      stream = new TopicStream(topicId);
      this.topicStreams.set(topicId, stream);
    }
    await stream.poll(this.mirror, maxPages);
    return stream;
  }

  private async account(ref: string, now: number): Promise<AccountInfo | null> {
    const key = ref.toLowerCase();
    const cached = this.accountCache.get(key);
    if (cached && (cached.value !== null || now - cached.at < RETRY_SECONDS)) return cached.value;
    const info = await fetchAccount(this.mirror, ref);
    this.accountCache.set(key, { value: info, at: now });
    if (info) {
      this.accountCache.set(info.account, { value: info, at: now });
      if (!this.balances.has(info.account)) this.balances.set(info.account, info.balanceTinybars);
    }
    return info;
  }

  private async refreshBalance(account: string): Promise<void> {
    if (!isEntityId(account)) return;
    const info = await fetchAccount(this.mirror, account);
    if (info) this.balances.set(info.account, info.balanceTinybars);
  }

  private async contractId(address: string, now: number): Promise<string | null> {
    const cached = this.contractIds.get(address);
    if (cached && (cached.value !== null || now - cached.at < RETRY_SECONDS)) return cached.value;
    const id = await fetchContractId(this.mirror, address);
    this.contractIds.set(address, { value: id, at: now });
    return id;
  }

  /** The topics an account created, oldest first (cached once found; retried while none). */
  private async firstTopics(info: AccountInfo, now: number): Promise<CreatedTopic[]> {
    const cached = this.createdTopicCache.get(info.account);
    if (cached && (cached.value.length > 0 || now - cached.at < RETRY_SECONDS)) return cached.value;
    const topics = await createdTopics(this.mirror, info.account, info.createdTimestamp, { limit: 5 });
    this.createdTopicCache.set(info.account, { value: topics, at: now });
    return topics;
  }

  private tokenInfo(tokenId: string): TokenInfo {
    return knownToken(tokenId) ?? this.tokenCache.get(tokenId) ?? { tokenId, symbol: tokenId, word: tokenId, decimals: 0, label: tokenId };
  }

  /** Looks up the decimals of tokens we do not know (a vault's rules may name another token). */
  private async prefetchTokens(agents: readonly AgentInput[], issues: string[]): Promise<void> {
    const ids = new Set<string>();
    for (const a of agents) {
      for (const e of a.vault.events) {
        // A limit's token, and the output token of a swap route or a swap request (its minimum output).
        const path = (e.name === "SwapRouteSet" || e.name === "LargeSwapRequested") && typeof e.args.path === "string" ? e.args.path : null;
        const token = e.name === "TokenLimitSet" && typeof e.args.token === "string" ? e.args.token : path && path.length >= 42 ? swapPathTokenOut(path) : "";
        const id = /^0x0{24}[0-9a-f]{16}$/.test(token) ? `0.0.${BigInt(`0x${token.slice(26)}`)}` : null;
        if (id && !knownToken(id) && !this.tokenCache.has(id)) ids.add(id);
      }
    }
    for (const id of ids) {
      const t = await this.soft(issues, `token ${id}`, () => fetchToken(this.mirror, id));
      if (t) {
        // Free text chosen by the token's creator: never shown as USDC or HBAR, never with a hidden character.
        const symbol = displaySymbol(t.symbol, id);
        this.tokenCache.set(id, { tokenId: id, symbol, word: symbol, decimals: t.decimals, label: symbol });
      }
    }
  }

  /**
   * Runs one fleet entity's read: any failure, transient or not, is an issue and the refresh
   * goes on (the caller falls back on its last read). `ok: false` with `value: null` then.
   */
  private async entity<T>(issues: string[], label: string, fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; value: null }> {
    try {
      return { ok: true, value: await fn() };
    } catch (error) {
      issues.push(isTransient(error) ? `${label}: the mirror node could not be read; its last read is shown` : `${label}: ${messageOf(error)}`);
      return { ok: false, value: null };
    }
  }

  /**
   * The messages of a platform topic paid by the platform or an operator (hcs-messages.md: the
   * platform or the verifier writes them). Without those accounts configured, nothing can be
   * checked: the messages are kept, and an issue says so.
   */
  private fromPlatform<T extends { payerAccountId: string }>(messages: readonly T[], issues: string[], topic: string): T[] {
    const writers = new Set([...this.accounts.platform, ...this.accounts.operators, ...this.accounts.verifier]);
    if (writers.size === 0) {
      if (messages.length > 0) issues.push(`the ${topic} topic's writers are not checked: no platform account is configured`);
      return [...messages];
    }
    return messages.filter((m) => writers.has(m.payerAccountId));
  }

  private vaultStream(address: string): LogStream | undefined {
    return this.logStreams.get(`AgentVault:${address}`);
  }

  /** The EVM addresses of the team's accounts and the demo owner: their vaults are always read. */
  private async priorityOwnerAddresses(now: number, issues: string[]): Promise<Set<string>> {
    const out = new Set<string>();
    const ids = [...this.accounts.team, ...(this.config.demoOwner ? [this.config.demoOwner] : [])];
    for (const id of ids) {
      const info = await this.soft(issues, `account ${id}`, () => this.account(id, now));
      if (info?.evmAddress) out.add(info.evmAddress.toLowerCase());
      out.add(toLongZeroAddressOrNull(id));
    }
    out.delete("");
    return out;
  }

  /**
   * The grants of the faucet's served list not already read on the mirror node (by transaction
   * id), each with its account: the line's, else the account of its address (at most
   * `SERVED_LOOKUPS_PER_REFRESH` new lookups per refresh; a lookup that fails waits for the next).
   */
  private async servedGrants(path: string, seen: ReadonlySet<string>, now: number, issues: string[]): Promise<Array<{ account: string; amount: bigint; txId: string }>> {
    const file = await readServedFile(path);
    if (file.kind === "absent") return [];
    if (file.kind === "error") {
      issues.push(file.error);
      return [];
    }
    if (file.skipped > 0) issues.push(`the faucet's served list: ${file.skipped} line(s) not in its format were skipped`);
    if (file.truncated) issues.push("the faucet's served list is larger than the indexer reads: its last lines are not counted");
    const out: Array<{ account: string; amount: bigint; txId: string }> = [];
    const counted = new Set<string>();
    let lookups = 0;
    let unresolved = 0;
    for (const line of file.lines) {
      if (seen.has(line.txId) || counted.has(line.txId)) continue;
      let account = line.account;
      if (account === null) {
        const cached = this.accountCache.get(line.address);
        if (cached !== undefined && (cached.value !== null || now - cached.at < RETRY_SECONDS)) account = cached.value?.account ?? null;
        else if (lookups < SERVED_LOOKUPS_PER_REFRESH) {
          lookups++;
          try {
            account = (await this.account(line.address, now))?.account ?? null;
          } catch {
            account = null;
          }
        }
      }
      if (account === null) {
        unresolved++;
        continue;
      }
      counted.add(line.txId);
      out.push({ account, amount: BigInt(line.usdcBaseUnits), txId: line.txId });
    }
    if (unresolved > 0) issues.push(`the faucet's served list: ${unresolved} address(es) have no Hedera account yet`);
    return out;
  }

  /** Runs one entity's read: a transient failure stops the refresh, anything else is an issue. */
  /**
   * Follows the faucet's grants to the accounts their USDC was sent to (src/faucetFollow.ts): each
   * followed account's outgoing USDC is read at most once a minute, a bounded number per refresh;
   * returns what tainted accounts moved to each account. A mirror node error leaves an account to
   * the next refresh.
   */
  private async followGrants(
    grants: Map<string, { amount: bigint; from: string | null }>,
    excluded: (account: string) => boolean,
    passThrough: (account: string) => boolean,
    tokenId: string,
    now: number,
  ): Promise<Map<string, bigint>> {
    const transfersOf = (account: string) => {
      const entry = this.grantFollow.get(account);
      if (entry === undefined || entry.gaps.length === 0) return entry?.stream.transfers;
      return [...entry.gaps.flatMap((gap) => gap.stream.transfers), ...entry.stream.transfers];
    };
    // A gap read again keeps every transfer already read (red team 2 review): the stream stays,
    // the gap [new first tainted receipt, where the stream started) is read by a bounded stream,
    // and its transfers join the stream's once it has read them all.
    const pollEntry = async (entry: FollowEntry) => {
      for (const gap of entry.gaps) if (!gap.stream.done) await gap.stream.poll(this.mirror, gap.from, 2);
      const done = entry.gaps.filter((gap) => gap.stream.done);
      if (done.length > 0) {
        entry.stream.transfers = [...done.flatMap((gap) => gap.stream.transfers), ...entry.stream.transfers].sort((a, b) =>
          compareTimestamps(a.consensusTimestamp, b.consensusTimestamp),
        );
        entry.gaps = entry.gaps.filter((gap) => !gap.stream.done);
      }
      await entry.stream.poll(this.mirror, entry.streamFrom, 2);
    };
    let polls = 0;
    let result = followFaucetMoney({ grants, transfersOf, excluded, passThrough });
    // a few rounds: an account found this refresh is read in the same one, while reads are left
    for (let round = 0; round <= FOLLOW_MAX_HOPS && polls < FOLLOW_POLLS_PER_REFRESH; round++) {
      let read = 0;
      for (const f of result.follow) {
        if (polls >= FOLLOW_POLLS_PER_REFRESH) break;
        if ((excluded(f.account) && !passThrough(f.account)) || !isEntityId(f.account)) continue;
        let entry = this.grantFollow.get(f.account);
        // first tainted earlier than where its reading started (a grant read late): read it again from there
        const earlier = entry !== undefined && entry.from !== null && (f.from === null || compareTimestamps(f.from, entry.from) < 0);
        if (entry === undefined) {
          entry = { stream: new OutgoingTransfers(f.account, tokenId), streamFrom: f.from, from: f.from, gaps: [], polledAt: Number.NEGATIVE_INFINITY };
          this.grantFollow.set(f.account, entry);
        } else if (earlier) {
          // only the gap is read; what the stream (and any earlier gap) read stays counted meanwhile
          entry.gaps.push({ stream: new OutgoingTransfers(f.account, tokenId, entry.from), from: f.from });
          entry.from = f.from;
          entry.polledAt = Number.NEGATIVE_INFINITY;
        }
        if (now - entry.polledAt < FOLLOW_POLL_SECONDS) continue;
        polls++;
        read++;
        try {
          await pollEntry(entry);
          entry.polledAt = now;
        } catch {
          // read again next refresh
        }
      }
      result = followFaucetMoney({ grants, transfersOf, excluded, passThrough });
      if (read === 0) break;
    }
    return result.moved;
  }

  private async soft<T>(issues: string[], label: string, fn: () => Promise<T>): Promise<T | null> {
    try {
      return await fn();
    } catch (error) {
      if (isTransient(error)) throw error;
      issues.push(`${label}: ${messageOf(error)}`);
      return null;
    }
  }

  // ---------------------------------------------------------------- health

  health(): Health {
    return healthOf(this, this.config, this.nowMs());
  }
}

/** A followed account: its stream (read from `streamFrom` on) and the gaps before it still being read. */
type FollowEntry = {
  stream: OutgoingTransfers;
  streamFrom: string | null;
  /** Where its reading starts once every gap is read (its first tainted receipt as known). */
  from: string | null;
  gaps: Array<{ stream: OutgoingTransfers; from: string | null }>;
  polledAt: number;
};

function toLongZeroAddressOrNull(id: string): string {
  return isEntityId(id) ? toLongZeroAddress(id).toLowerCase() : "";
}

/** The `Voted` events of every `ReceiptVotes` deployment, in chain order, each receipt hash once (the first vote). */
export function oncePerReceipt(events: readonly ChainEvent[]): ChainEvent[] {
  const seen = new Set<string>();
  return [...events].sort(byChainOrder).filter((e) => {
    if (e.name !== "Voted") return false;
    try {
      const hash = argBytes32(e, "receiptHash");
      if (seen.has(hash)) return false;
      seen.add(hash);
      return true;
    } catch {
      return false;
    }
  });
}

function keepValid<T>(items: T[], schema: { safeParse(v: unknown): { success: boolean } }, issues: string[], what: string): T[] {
  return items.filter((item) => {
    const ok = schema.safeParse(item).success;
    if (!ok) issues.push(`a ${what} was skipped: it does not fit its format`);
    return ok;
  });
}

export function componentStates(view: Pick<IndexerView, "snapshot" | "deployment">): Health["components"] {
  const deployment = view.deployment;
  const d = deployment?.kind === "present" ? deployment.deployments : null;
  const state = (ready: boolean, built: boolean): ComponentState => (!ready ? "not-deployed" : built ? "ok" : view.snapshot ? "error" : "warming-up");
  const snap = view.snapshot;
  return {
    machines: state(d !== null && readyContract(d, "EnclaveRegistry") !== null, snap?.machines != null),
    skills: state(d !== null && readyContract(d, "SkillRegistry") !== null, snap?.skills != null),
    ledger: state(d !== null && readyContract(d, "EnclaveRegistry") !== null, snap?.ledger != null),
    fleet: state(d !== null && readyContract(d, "AgentVaultFactory") !== null, snap?.fleet != null),
  };
}

export function healthOf(view: IndexerView, config: Pick<ApiConfig, "refreshMs" | "demoOwner">, nowMs: number): Health {
  const deployment = view.deployment;
  const snap = view.snapshot;
  const last = view.lastRefresh;
  let status: Health["status"];
  if (deployment === null) status = "warming-up";
  else if (deployment.kind === "absent") status = "not-deployed";
  else if (deployment.kind === "invalid") status = "deployment-invalid";
  else if (!snap) status = last && !last.ok ? "degraded" : "warming-up";
  else status = last && !last.ok ? "degraded" : "ok";
  const d = deployment?.kind === "present" ? deployment.deployments : null;
  const contracts: Health["deployment"]["contracts"] = {};
  if (d) {
    for (const [name, c] of Object.entries(d.contracts)) {
      if (c) contracts[name] = { address: c.address, contractId: c.contractId || null };
    }
  }
  return {
    status,
    service: "indexer",
    network: "hedera-testnet",
    now: new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, "Z"),
    updatedAt: snap?.updatedAt ?? null,
    refreshMs: config.refreshMs,
    lastRefresh: last,
    deployment: {
      file: deployment?.kind === "present" ? "present" : deployment?.kind === "invalid" ? "invalid" : "absent",
      updatedAt: d?.updatedAt ?? null,
      contracts,
      topics: { machines: d?.topics.machines || null, skills: d?.topics.skills || null, verify: d?.topics.verify || null },
    },
    components: componentStates(view),
    demoOwner: config.demoOwner,
    classificationComplete: snap?.classificationComplete ?? false,
    issues: snap?.issues ?? [],
  };
}
