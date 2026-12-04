/**
 * Offline doubles for the skill base's tests: a skill machine on the kit's mocks (TEE, Hedera,
 * facilitator, registries), the supervisor running in-process on temporary folders with fake
 * worker scripts, fake chain reads, fake USDC transfers, and a client that seals and pays.
 */
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach } from "vitest";
import { createLogger, Machine, PaymentGate, sealInnerRequest, type InnerResponse, type Logger } from "@am/enclave-kit";
import { createMockAttester } from "@am/enclave-kit";
import {
  createMockAdmission,
  createMockErc8004,
  createMockFacilitator,
  createMockHedera,
  createMockPayers,
  createMockRegistryOperator,
  payFor,
  type MockFacilitator,
} from "@am/enclave-kit/testing";
import { decodeHcsMessage, LedgerLineMessageSchema, type LedgerLine } from "@am/sdk";
import { keccak256 } from "viem";
import type { GateChainReads, SkillRecord } from "../src/chain.ts";
import { loadSkill, type LoadedSkill } from "../src/config.ts";
import { loadDriver, SkillGate } from "../src/gate.ts";
import type { PlanBuyer } from "../src/plan.ts";
import { RecipientBook, Splitter, type PreparedTransfer, type SplitLeg, type UsdcTransfers } from "../src/split.ts";
import { FileWorker } from "../src/worker.ts";
import { supervise } from "../worker/supervisor.ts";

const temps: string[] = [];
const stops: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

export async function tempDir(prefix = "skill-base-test-"): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

export const onCleanup = (stop: () => void | Promise<void>) => stops.push(stop);

/** Writes a worker script (plain JavaScript run by Node) and returns its path. */
export async function workerScript(source: string): Promise<string> {
  const dir = await tempDir("skill-base-worker-");
  const file = path.join(dir, "worker.mjs");
  await writeFile(file, source);
  return file;
}

/**
 * The gate's grace in the tests that run a real supervisor. The grace only bounds how long the gate
 * waits for a supervisor that never reports: a passing test never waits for it (the gate returns at
 * the report). 10 s rather than a few hundred ms, so a slow runner cannot turn a report that comes a
 * second or two after the time limit into a no-answer.
 */
export const TEST_GRACE_MS = 10_000;

/** The folders of a machine, and the supervisor running on them (in this process, never sweeping). */
export type WorkerDirs = { inDir: string; outDir: string; ctlDir: string; tmpDir: string };
export type Commands = Record<string, string[]> | ((dirs: WorkerDirs) => Record<string, string[]>);

/**
 * Starts the supervisor and resolves once it is idle (its boot clean-up done, the request found
 * at boot read). A request written before that is one "found at boot", which the supervisor never
 * runs (on purpose: a restarted supervisor does not run an old call again); the boot read and the
 * gate's first write were a fraction of a millisecond apart, so without this wait a test's first
 * call was ignored about once in 50 runs under load (no-answer at the time limit plus the grace).
 */
export async function startWorker(commands: Commands, options: { timeoutMs?: number; graceMs?: number; env?: Record<string, string> } = {}) {
  const inDir = await tempDir("skill-base-in-");
  const outDir = await tempDir("skill-base-out-");
  const ctlDir = await tempDir("skill-base-ctl-");
  const tmpDir = await tempDir("skill-base-tmp-");
  const controller = new AbortController();
  const resolved = typeof commands === "function" ? commands({ inDir, outDir, ctlDir, tmpDir }) : commands;
  let idle!: () => void;
  const ready = new Promise<void>((resolve) => (idle = resolve));
  const done = supervise({ inDir, outDir, ctlDir, tmpDir, scratchDirs: [], runAs: null, sysvIpc: false, commands: resolved, timeoutMs: options.timeoutMs ?? 20_000, pollMs: 20, env: options.env ?? {}, sweep: false, signal: controller.signal, onIdle: idle });
  onCleanup(async () => {
    controller.abort();
    await done.catch(() => {});
  });
  // a supervisor that stops at boot (its clean-up failed) fails the test here, not as a no-answer later
  await Promise.race([ready, done.then(() => Promise.reject(new Error("the supervisor stopped before it was idle")))]);
  const worker = new FileWorker({ inDir, outDir, ctlDir, timeoutMs: options.timeoutMs ?? 20_000, graceMs: options.graceMs ?? TEST_GRACE_MS, pollMs: 20 });
  return { inDir, outDir, ctlDir, tmpDir, worker };
}

/** Resolves when `file` exists (the gate wrote it), polling; rejects after `ms`. */
export async function waitForFile(file: string, ms = 10_000): Promise<void> {
  const until = Date.now() + ms;
  for (;;) {
    if (await access(file).then(() => true, () => false)) return;
    if (Date.now() > until) throw new Error(`${file} did not appear within ${ms} ms`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

export const MACHINE_ACCOUNT = "0.0.7019029";
export const CREATOR = { address: "0x00000000000000000000000000000000000c0de1", account: "0.0.786401" } as const;
export const OPERATOR = { address: "0x1111111111111111111111111111111111111111", account: "0.0.7101" } as const;
export const PLATFORM = { address: "0x2222222222222222222222222222222222222222", account: "0.0.7102" } as const;
export const GATEWAY = { account: "0.0.7300", agentId: 212n } as const;

/** Builds a manifest (sealed skill) as exact bytes, with the given tool. */
export function manifestBytes(overrides: Record<string, unknown> = {}): Uint8Array {
  const manifest = {
    name: "echo-skill",
    version: "1.0.0",
    summary: "Copies a text file.",
    tool: {
      name: "copy",
      inputs: [
        { name: "docs", type: "files", mediaTypes: ["text/plain", "text/markdown"], maxCount: 2, maxTotalBytes: 4096 },
        { name: "note", type: "text", maxLength: 40 },
      ],
      outputs: [{ name: "copy", type: "file", mediaType: "text/plain" }],
    },
    runtime: "sealed",
    image: "registry.example/echo-skill@sha256:" + "ab".repeat(32),
    permissions: { network: "none", files: "in/out", maxInputBytes: 4096 },
    price: "0.05",
    split: { creator: 8500, operator: 1000, platform: 500 },
    creator: { account: CREATOR.account, address: CREATOR.address },
    ...overrides,
  };
  return new TextEncoder().encode(JSON.stringify(manifest));
}

export function echoSkill(config: Record<string, unknown> = {}, manifest: Uint8Array = manifestBytes()): LoadedSkill {
  return loadSkill(
    {
      skill: "echo-skill",
      version: "1.0.0",
      driver: "single",
      outputs: { copy: { file: "copy.txt", maxBytes: 4096 } },
      worker: { timeoutMs: 20_000, mode: "run" },
      requestTimeoutMs: 45_000,
      ...config,
    },
    manifest,
  );
}

/** The chain as the gate reads it: one skill record, the operator, the platform, the gateway. */
export function fakeReads(options: {
  record?: Partial<SkillRecord> | null;
  manifestHash?: `0x${string}`;
  gatewayAddress?: string;
  gatewayAccount?: string;
  gatewayHpke?: `0x${string}`;
  operator?: string | null;
  agentWallet?: string | null;
  admitted?: boolean;
  /** The machine's USDC balance as the mirror node gives it (B15); absent: the reads have no balance read. */
  usdcBalance?: () => bigint;
} = {}): GateChainReads & { skillReads: number } {
  const accounts: Record<string, string> = {
    [CREATOR.address]: CREATOR.account,
    [OPERATOR.address]: OPERATOR.account,
    [PLATFORM.address]: PLATFORM.account,
  };
  if (options.gatewayAddress) accounts[options.gatewayAddress.toLowerCase()] = options.gatewayAccount ?? GATEWAY.account;
  const self = {
    skillReads: 0,
    async skill() {
      self.skillReads++;
      if (options.record === null) return null;
      return {
        status: "verified" as const,
        creator: CREATOR.address as `0x${string}`,
        price: 50_000n,
        split: { creator: 8500, operator: 1000, platform: 500 },
        manifestHash: options.manifestHash ?? ("0x" + "00".repeat(32)) as `0x${string}`,
        ...options.record,
      };
    },
    async operatorOf() {
      return options.operator === undefined ? (OPERATOR.address as `0x${string}`) : (options.operator as `0x${string}` | null);
    },
    async platform() {
      return PLATFORM.address as `0x${string}`;
    },
    async admissionOf(address: string) {
      if (options.gatewayAddress && address.toLowerCase() === options.gatewayAddress.toLowerCase() && options.gatewayHpke) return { hpkeKey: options.gatewayHpke, expiresAt: 4_000_000_000 };
      return null;
    },
    async accountIdOf(evm: string) {
      return accounts[evm.toLowerCase()] ?? null;
    },
    async evmAddressOf(accountId: string) {
      return Object.entries(accounts).find(([, id]) => id === accountId)?.[0] ?? null;
    },
    async isAdmitted(address: string) {
      return options.admitted !== false && options.gatewayAddress !== undefined && address.toLowerCase() === options.gatewayAddress.toLowerCase();
    },
    async agentWalletOf() {
      return options.agentWallet === undefined ? (options.gatewayAddress?.toLowerCase() ?? null) : options.agentWallet;
    },
  };
  const balance = options.usdcBalance;
  if (balance !== undefined) return Object.assign(self, { usdcBalanceOf: async (_account: string) => balance() });
  return self;
}

/** USDC transfers in memory: each prepared transfer gets an id, `submit` succeeds unless told otherwise. */
type Outcome = "success" | "failed" | "unknown";
/** `status`: one answer for every lookup, or a list of answers (the last one repeats). */
export function fakeTransfers(options: { outcome?: Array<"ok" | "refused" | "throw">; status?: Outcome | Outcome[] } = {}) {
  let n = 0;
  const statuses: Outcome[] = Array.isArray(options.status) ? [...options.status] : [options.status ?? "unknown"];
  const sent: Array<{ txId: string; from: string; legs: SplitLeg[] }> = [];
  const outcomes = [...(options.outcome ?? [])];
  const self: UsdcTransfers & { sent: typeof sent; prepared: number; statusAsked: string[] } = {
    sent,
    prepared: 0,
    statusAsked: [],
    async prepare(from, legs): Promise<PreparedTransfer> {
      self.prepared++;
      const txId = `${from}-${1_796_900_500 + n++}-000000001`;
      return {
        txId,
        async submit() {
          const outcome = outcomes.shift() ?? "ok";
          if (outcome === "throw") throw new Error("node did not answer");
          if (outcome === "refused") return false;
          sent.push({ txId, from, legs: legs.map((l) => ({ ...l })) });
          return true;
        },
      };
    },
    async status(txId) {
      self.statusAsked.push(txId);
      return statuses.length > 1 ? statuses.shift()! : statuses[0]!;
    },
  };
  return self;
}

export type SkillTestMachine = Awaited<ReturnType<typeof createSkillTestMachine>>;

/** A whole skill machine, offline: the kit's mocks, our gate, the supervisor on temporary folders. */
export async function createSkillTestMachine(options: {
  skill: LoadedSkill;
  commands: Commands;
  reads?: GateChainReads;
  transfers?: ReturnType<typeof fakeTransfers>;
  planBuyer?: (machine: Machine, reads: GateChainReads, log: Logger) => PlanBuyer | null;
  workerEnv?: Record<string, string>;
  logSink?: (line: string) => void;
  /** The clock of the gate and of the kit (their timers stay real). */
  now?: () => number;
  /** The gate's plan budget (ms), shorter than the real one in a test. */
  planBudgetMs?: number;
}) {
  const facilitator: MockFacilitator = createMockFacilitator();
  const hedera = createMockHedera();
  const log = createLogger({ sink: options.logSink ?? (() => {}) });
  let machine: Machine | null = null;
  const payments = new PaymentGate({ facilitators: [facilitator], payTo: () => machine?.payTo ?? null, log });
  const { createMachineKeys } = await import("@am/enclave-kit");
  const keys = await createMachineKeys();
  machine = await Machine.create(
    {
      role: `skill:${options.skill.manifest.name}`,
      skillVersion: options.skill.manifest.version,
      imageVersion: "0.1.0-test",
      publicUrl: "https://skill.example",
      enclaveRegistry: "0x00000000000000000000000000000000006b1a01",
      identity: { name: "test skill", description: "A sealed skill in a test.", services: [] },
      pollMs: { funding: 5, admission: 5, retry: 5 },
      maxInFlightPerPayer: 1,
      requestTimeoutMs: options.skill.config.requestTimeoutMs,
      maxSealedBytes: options.skill.maxSealedBytes,
    },
    {
      keys,
      attester: createMockAttester(),
      hedera,
      admission: createMockAdmission(true),
      erc8004: createMockErc8004({ owner: keys.address }),
      registry: createMockRegistryOperator(),
      payments,
      payers: createMockPayers({ "0.0.8001": "0x5b38da6a701c568545dcfcb03fcb875f56beddc4", "0.0.8002": "0xab8483f64d9c6d1ecf9b849ae677dd3315835cb2" }),
      log,
      ...(options.now ? { now: options.now } : {}),
    },
  );
  const m = machine;
  onCleanup(() => m.stop());
  const reads = options.reads ?? fakeReads({ manifestHash: options.skill.manifestHash });
  const transfers = options.transfers ?? fakeTransfers();
  const splitter = new Splitter({ transfers, recipients: new RecipientBook({ reads, machineAddress: keys.address }), ledger: m.ledger, account: () => m.state.account, base: options.skill.config.split.base, log, retryMs: 5 });
  const { worker, inDir, outDir, tmpDir } = await startWorker(options.commands, { timeoutMs: options.skill.config.worker.timeoutMs, ...(options.workerEnv ? { env: options.workerEnv } : {}) });
  const planBuyer = options.planBuyer ? options.planBuyer(m, reads, log) : null;
  const gate = new SkillGate({ machine: m, driver: await loadDriver(options.skill.config.driver), skill: options.skill, reads, worker, splitter, planBuyer, log, ...(options.now ? { now: options.now } : {}), ...(options.planBudgetMs ? { planBudgetMs: options.planBudgetMs } : {}) });
  await m.start();
  await gate.refresh();
  return { machine: m, gate, facilitator, hedera, reads, transfers, splitter, worker, inDir, outDir, tmpDir, keys };
}

/** Seals a `/run` call to the machine's key and posts it; pays the 402 when `pay` is set. */
export async function callRun(machine: Machine, body: unknown, options: { pay?: boolean; payer?: string; path?: string } = {}) {
  const sealed = await sealInnerRequest(machine.keys.hpke.publicKey, { path: options.path ?? "/run", body });
  const post = (headers: Record<string, string> = {}) =>
    machine.app.request("/sealed/v1", { method: "POST", body: sealed.message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream", ...headers } });
  let response = await post();
  if (response.status === 402 && options.pay !== false) {
    const { header } = payFor(response, options.payer ? { payer: options.payer } : {});
    response = await post({ "payment-signature": header });
  }
  const inner: InnerResponse | null = response.status === 200 ? await sealed.openResponse(new Uint8Array(await response.arrayBuffer())) : null;
  return { response, inner, plaintext: sealed.plaintext };
}

/** The ledger lines a machine wrote to its topic, decoded. */
export function ledgerLines(hedera: ReturnType<typeof createMockHedera>): LedgerLine[] {
  const lines: LedgerLine[] = [];
  for (const messages of hedera.messages.values()) {
    for (const bytes of messages) {
      const decoded = decodeHcsMessage(LedgerLineMessageSchema, bytes);
      if (decoded.ok) lines.push(decoded.message.line);
    }
  }
  return lines;
}

/** A text file as `skill_run` sends it. */
export function fileEntry(name: string, mediaType: string, text: string | Uint8Array) {
  const bytes = typeof text === "string" ? Buffer.from(text) : Buffer.from(text);
  return { name, mediaType, size: bytes.length, data: bytes.toString("base64") };
}

export const keccakOf = (bytes: Uint8Array) => keccak256(bytes);
