/**
 * Fakes for the fleet tools: an owner signer that records every operation, a fleet host that signs
 * real birth certificates with a test key, and reads over in-memory topics. No network, no key.
 */
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildBirthCertificate,
  encodeHcsMessage,
  JournalMessageSchema,
  keccak256CanonicalJson,
  rulesHashOfText,
  signBirthCertificate,
  type Deployments,
  type JournalMessage,
} from "@am/sdk";
import { PrivateKey } from "@hiero-ledger/sdk";
import { decodeFunctionData, keccak256, toBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { z } from "zod";
import { VAULT_FACTORY_ABI, VAULT_OWNER_ABI } from "../abi.ts";
import type { FleetHostClient, HostActivateAnswer, HostLaunchAnswer } from "../hostClient.ts";
import type { Address, OwnerChain } from "../ownerChain.ts";
import type { FleetReads, OwnerAccountKey, VaultView } from "../reads.ts";
import { swapTermsHash, type FleetDeps } from "../tools.ts";
import type { ConfirmAnswer, ConfirmRequest } from "../types.ts";

export const OWNER_ACCOUNT = "0.0.7019100";
export const OWNER_EVM: Address = "0x5b38da6a701c568545dcfcb03fcb875f56beddc4";
export const VAULT: Address = "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4";
export const VAULT_ID = "0.0.7019502";
export const AGENT_ACCOUNT = "0.0.7019501";
export const START_MS = 1_796_319_600_000;
export const hostAccount = privateKeyToAccount(keccak256(toBytes("fleet tools test: host")));
export const HOST = hostAccount.address.toLowerCase();
export const AGENT: Address = privateKeyToAccount(keccak256(toBytes("fleet tools test: agent"))).address.toLowerCase() as Address;

export const DEPLOYMENTS: Deployments = {
  network: "hedera-testnet",
  chainId: 296,
  updatedAt: "2026-12-04T10:00:00Z",
  contracts: {
    EnclaveRegistry: { address: "0x00000000000000000000000000000000006b1a01", contractId: "0.0.7019009", deployTx: `0x${"01".repeat(32)}` },
    AgentVaultFactory: { address: "0x00000000000000000000000000000000006b1a05", contractId: "0.0.7019013", deployTx: `0x${"05".repeat(32)}` },
  },
  external: {
    usdc: { tokenId: "0.0.429274", address: "0x0000000000000000000000000000000000068cda", decimals: 6 },
    saucerUsdc: { tokenId: "0.0.5449", address: "0x0000000000000000000000000000000000001549", decimals: 6 },
    erc8004: { identity: "0x8004A818BFB912233c491871b3d84c89A494BD9e", reputation: "0x8004B663056A597Dffe9eCcC1965A193B7388713", validation: "0x8004Cb1BF31DAf7788923b405b754f57acEB4272" },
    saucerswap: {
      swapRouterV2: { contractId: "0.0.1414040", address: "0x0000000000000000000000000000000000159398" },
      quoterV2: { contractId: "0.0.1390002", address: "0x00000000000000000000000000000000001535b2" },
      routerV1: { contractId: "0.0.19264", address: "0x0000000000000000000000000000000000004b40" },
    },
    oracles: { chainlinkHbarUsd: "0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a", supraPush: "0x6Cd59830AAD978446e6cc7f6cc173aF7656Fb917" },
    daimoP256Verifier: "0xc2b78104907F722DABAc4C69f826a522B2754De4",
  },
  topics: {},
};

export type Op = { op: string; fn?: string; args: unknown[] };
type TopicMessage = { sequenceNumber: number; lastSequenceNumber: number; consensusTimestamp: string; payerAccountId: string; bytes: Uint8Array };

/** A key-shaped string built at run time (a fixed test scalar, never a real key): it signs the launches. */
const fakeKey = () => "ab".repeat(32);
/** The public key the fake mirror node shows for the owner account (that of `fakeKey`). */
export const OWNER_PUBLIC_KEY = PrivateKey.fromStringECDSA(fakeKey()).publicKey.toStringRaw().toLowerCase();
/** The two test pools (test S9): WHBAR base units out per 1 USDC in, on V2 and V1. */
export const POOL_RATES = { V2: 42_380_807n, V1: 39_469_369n } as const;

/** Request 3's terms: SaucerSwap USDC → WHBAR on V2 (0.3 %), at least 29 WHBAR out. */
export const SWAP_TERMS = {
  venue: 0,
  path: "0x0000000000000000000000000000000000001549000bb80000000000000000000000000000000000003ad2" as `0x${string}`,
  amountOutMin: 2_900_000_000n,
};

export function fakeFleet(options: { confirm?: (request: ConfirmRequest) => Promise<ConfirmAnswer>; withOwner?: boolean } = {}) {
  const configDir = mkdtempSync(join(tmpdir(), "fleet-tools-"));
  if (options.withOwner !== false) {
    writeFileSync(join(configDir, "owner.json"), JSON.stringify({ version: 1, accountId: OWNER_ACCOUNT, keyType: "ecdsa", privateKey: fakeKey() }), { mode: 0o600 });
    chmodSync(join(configDir, "owner.json"), 0o600);
  }
  let clock = START_MS;
  let txCounter = 0;
  const nextTx = () => `${OWNER_ACCOUNT}-${Math.floor(clock / 1000)}-${String(++txCounter).padStart(9, "0")}`;
  const ops: Op[] = [];
  const topics = new Map<string, TopicMessage[]>();
  let topicCounter = 8000;
  const confirmRequests: ConfirmRequest[] = [];
  const opened: string[] = [];
  const vaults = new Map<Address, VaultView>();
  /** What each route quotes per 1 USDC (null: it does not quote); `quotes` lists the reads. */
  const pools: { V2: bigint | null; V1: bigint | null } = { ...POOL_RATES };
  const quotes: Array<{ venue: string; amountIn: bigint }> = [];
  let ownerKey: OwnerAccountKey | null = { keyType: "ecdsa", publicKey: OWNER_PUBLIC_KEY };
  const allowances = new Map<string, bigint>();

  const append = (topicId: string, bytes: Uint8Array, payer: string) => {
    const list = topics.get(topicId) ?? [];
    topics.set(topicId, list);
    clock += 1000;
    list.push({ sequenceNumber: list.length + 1, lastSequenceNumber: list.length + 1, consensusTimestamp: `${Math.floor(clock / 1000)}.000000001`, payerAccountId: payer, bytes });
  };

  const chain: OwnerChain = {
    accountId: OWNER_ACCOUNT,
    async createVault(factoryId, data) {
      const decoded = decodeFunctionData({ abi: VAULT_FACTORY_ABI, data });
      ops.push({ op: "createVault", args: [factoryId, decoded.args[0]] });
      const cfg = decoded.args[0] as { rulesHash: Hex; endsAt: bigint; guardian: Address };
      vaults.set(VAULT, { owner: OWNER_EVM, agent: "0x0000000000000000000000000000000000000000", guardian: cfg.guardian, paused: false, killed: false, endsAt: Number(cfg.endsAt), isStopped: false, policy: cfg.rulesHash });
      return { txId: nextTx(), status: "success", revertReason: null, vaultAddress: VAULT, vaultId: VAULT_ID };
    },
    async callContract(contractId, data) {
      const decoded = decodeFunctionData({ abi: VAULT_OWNER_ABI, data });
      ops.push({ op: "callContract", fn: decoded.functionName, args: [contractId, ...(decoded.args ?? [])] });
      const v = vaults.get(VAULT);
      if (v && decoded.functionName === "pause") v.paused = true;
      if (v && decoded.functionName === "unpause") v.paused = false;
      if (v && decoded.functionName === "kill") v.killed = true;
      if (v && decoded.functionName === "registerAgent") v.agent = (decoded.args![0] as { agent: Address }).agent;
      return { txId: nextTx(), status: "success", revertReason: null };
    },
    async approveAllowances(spenderId, list) {
      ops.push({ op: "approveAllowances", args: [spenderId, list.map((a) => ({ ...a }))] });
      for (const a of list) allowances.set(`${spenderId}|${a.tokenId}`, a.amount);
      return { txId: nextTx() };
    },
    async createTopic(memo) {
      const topicId = `0.0.${++topicCounter}`;
      topics.set(topicId, []);
      ops.push({ op: "createTopic", args: [memo] });
      return { txId: nextTx(), topicId };
    },
    async submitMessage(topicId, message) {
      ops.push({ op: "submitMessage", args: [topicId, message] });
      append(topicId, message, OWNER_ACCOUNT);
      return { txId: nextTx() };
    },
    async sendHbar(to, tinybars) {
      ops.push({ op: "sendHbar", args: [to, tinybars] });
      return { txId: nextTx() };
    },
    close() {},
  };

  const launches: unknown[] = [];
  /** The model the fake host says it buys (`GET /health`); `undefined` = an older host that does not say. */
  let hostModel: string | null | undefined = "deepseek/deepseek-v4.1-flash-1017";
  let hostPrice: bigint | null = null;
  const healthReads = { count: 0 };
  const host: FleetHostClient = {
    hostAddress: async () => HOST,
    // a public read, not an operation: not in `ops` (which lists what is signed or sent)
    aiOffer: async () => {
      healthReads.count += 1;
      return { model: hostModel, pricePerDecision: hostPrice };
    },
    async launch(body): Promise<HostLaunchAnswer> {
      launches.push(body);
      ops.push({ op: "host.launch", args: [body] });
      const b = body as { name: string; template: string; vault: Address | null; rulesJson: string | null };
      const rulesHash = b.rulesJson !== null ? rulesHashOfText(b.rulesJson) : keccak256CanonicalJson({ template: b.template });
      const certificate = await signBirthCertificate(
        buildBirthCertificate({ agent: AGENT, owner: OWNER_EVM, templateId: b.template, rulesHash, vault: b.vault ?? "0x0000000000000000000000000000000000000000", bornAt: Math.floor(clock / 1000) }),
        hostAccount,
      );
      return { v: 1, agent: { name: b.name, address: AGENT, phase: "born", certificate, activateBefore: new Date(clock + 1_800_000).toISOString() } };
    },
    async activate(address): Promise<HostActivateAnswer> {
      ops.push({ op: "host.activate", args: [address] });
      topics.set("0.0.9001", topics.get("0.0.9001") ?? []);
      return {
        v: 1,
        agent: {
          name: "dca-1",
          address: address as Address,
          account: AGENT_ACCOUNT,
          journalTopic: "0.0.9001",
          ledgerTopic: "0.0.9002",
          erc8004AgentId: "212",
          links: { journal: "https://hashscan.io/testnet/topic/0.0.9001", ledger: "https://hashscan.io/testnet/topic/0.0.9002", identity: null },
          journalTxId: `${AGENT_ACCOUNT}-1796319600-000000001`,
        },
      };
    },
  };

  const reads: FleetReads = {
    async vault(address) {
      const v = vaults.get(address.toLowerCase() as Address);
      if (!v) throw new Error("no vault");
      return { ...v, isStopped: v.killed || Math.floor(clock / 1000) >= v.endsAt };
    },
    tokenLimit: async () => ({ listed: true, dailyCap: 2_000_000n, maxPerOp: 500_000n, spent: 500_000n }),
    topUp: async () => ({ cap: 400_000n, spent: 90_000n }),
    // Request 3: the latest swap request of the registered agent, made at the start of the test.
    request: async (_vault, id) => ({
      action: 2,
      token: "0x0000000000000000000000000000000000001549",
      amount: id === 3n ? 1_500_000n : 0n,
      approvedUntil: 0,
      executed: false,
      requestedAt: id === 3n || id === 2n ? Math.floor(START_MS / 1000) : 0,
      agent: AGENT,
      terms: id === 3n ? (swapTermsHash(SWAP_TERMS) as `0x${string}`) : `0x${"00".repeat(32)}`,
    }),
    swapRequest: async (_vault, id) => (id === 3n ? { ...SWAP_TERMS } : null),
    pendingRequest: async (_vault, action) => (action === 2 ? 3n : 0n),
    allowance: async (_owner, spender, token) => allowances.get(`${spender}|${token}`) ?? 0n,
    async account(id) {
      if (id === OWNER_ACCOUNT) return { accountId: OWNER_ACCOUNT, hbarTinybars: 100n * 100_000_000n, tokens: new Map([["0.0.5449", 50_000_000n]]) };
      if (id === AGENT_ACCOUNT) return { accountId: AGENT_ACCOUNT, hbarTinybars: 24n * 100_000_000n, tokens: new Map() };
      return null;
    },
    contractId: async () => VAULT_ID,
    async topic(topicId, after) {
      const all = topics.get(topicId) ?? [];
      const messages = after === undefined ? all : all.filter((m) => Number(m.consensusTimestamp) > Number(after));
      return { messages, resumeAfter: messages.at(-1)?.consensusTimestamp ?? null, incompleteChunks: 0 };
    },
    isAdmitted: async (address, role) => address === HOST && role === "fleet-host",
    admission: async () => ({ hpkeKey: `0x${"11".repeat(32)}` as Hex, admittedAt: 1_796_300_000, expiresAt: 1_797_000_000 }),
    chainlinkPrice: async () => 5_036_552n,
    async quote(venue, _path, amountIn) {
      quotes.push({ venue, amountIn });
      const rate = pools[venue];
      return rate === null ? null : (amountIn * rate) / 1_000_000n;
    },
    ownerKey: async (id) => (id === OWNER_ACCOUNT ? ownerKey : null),
  };

  const deps: FleetDeps = {
    configDir,
    now: () => clock,
    randomHex: () => "7f3a9c",
    sleep: async (ms) => {
      clock += ms;
    },
    confirm: async (request) => {
      confirmRequests.push(request);
      return options.confirm ? options.confirm(request) : true;
    },
    openOwnerChain: (wallet) => {
      opened.push(wallet.accountId);
      return chain;
    },
    host,
    reads,
    indexerFleet: null,
    deployments: DEPLOYMENTS,
    journalWaitMs: 10_000,
    pollMs: 1000,
  };

  return {
    deps,
    configDir,
    ops,
    topics,
    vaults,
    allowances,
    confirmRequests,
    opened,
    launches,
    /** The agent writes to its journal (as the host would). */
    journal(message: z.input<typeof JournalMessageSchema>, topicId = "0.0.9001") {
      append(topicId, encodeHcsMessage(JournalMessageSchema, message), AGENT_ACCOUNT);
    },
    advance(ms: number) {
      clock += ms;
    },
    healthReads,
    pools,
    quotes,
    /** The key the mirror node shows for the owner account (null: none). */
    setOwnerKey(key: OwnerAccountKey | null) {
      ownerKey = key;
    },
    /** The host's AI model, as its health says (to test the drafts and the launch check). */
    setHostModel(model: string | null | undefined, pricePerDecision: bigint | null = null) {
      hostModel = model;
      hostPrice = pricePerDecision;
    },
    now: () => clock,
  };
}

export type FakeFleet = ReturnType<typeof fakeFleet>;
export type { JournalMessage };
