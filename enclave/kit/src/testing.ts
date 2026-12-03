/**
 * Test doubles for the machines' network edges (`@am/enclave-kit/testing`): an x402 facilitator,
 * a payer that answers a 402, the Hedera account and HCS calls, the chain reads. Nothing here
 * talks to a network. Used by the kit's, the gateway's and the deploy package's tests.
 */
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import type { FacilitatorClient } from "@x402/core/server";
import type { PaymentPayload, PaymentRequirements, SettleResponse, SupportedResponse, VerifyResponse } from "@x402/core/types";
import { BRAND } from "@am/sdk";
import type { AdmissionReader, RegistryOperatorOps } from "./admission.ts";
import type { TeeAttester } from "./attestation/evidence.ts";
import { createMockAttester } from "./attestation/mock.ts";
import type { Erc8004Ops } from "./erc8004.ts";
import type { HederaOps } from "./hedera.ts";
import { createMachineKeys, type MachineKeys } from "./keys.ts";
import { createLogger } from "./log.ts";
import { Machine, type MachineConfig } from "./machine.ts";
import type { PayerDirectory } from "./payers.ts";
import { PaymentGate, X402_NETWORK } from "./x402.ts";

export type MockFacilitator = FacilitatorClient & {
  verified: PaymentPayload[];
  settled: PaymentPayload[];
  /** Make the next settlements fail (`true`) or succeed. */
  failSettlement: boolean;
  /** Make `/supported` fail, as an unreachable facilitator does. */
  down: boolean;
};

/** A facilitator that accepts any payload whose `payload.transaction` is `mock-ok`. */
export function createMockFacilitator(options: { feePayer?: string; firstTxSeconds?: number } = {}): MockFacilitator {
  let seconds = options.firstTxSeconds ?? 1_796_900_000;
  const feePayer = options.feePayer ?? "0.0.7000";
  const self: MockFacilitator = {
    verified: [],
    settled: [],
    failSettlement: false,
    down: false,
    async getSupported(): Promise<SupportedResponse> {
      if (self.down) throw new Error("facilitator unreachable");
      return { kinds: [{ x402Version: 2, scheme: "exact", network: X402_NETWORK, extra: { feePayer } }], extensions: ["bazaar"], signers: {} };
    },
    async verify(payload: PaymentPayload, _requirements: PaymentRequirements): Promise<VerifyResponse> {
      self.verified.push(payload);
      const p = payload.payload as { transaction?: unknown; payer?: unknown };
      if (p.transaction !== "mock-ok") return { isValid: false, invalidReason: "invalid_transaction" };
      return { isValid: true, payer: typeof p.payer === "string" ? p.payer : "0.0.8001" };
    },
    async settle(payload: PaymentPayload, requirements: PaymentRequirements): Promise<SettleResponse> {
      self.settled.push(payload);
      const p = payload.payload as { payer?: unknown };
      const payer = typeof p.payer === "string" ? p.payer : "0.0.8001";
      if (self.failSettlement) return { success: false, errorReason: "transaction_failed", transaction: "", network: requirements.network, payer };
      seconds += 1;
      return { success: true, transaction: `${feePayer}@${seconds}.000000042`, network: requirements.network, payer };
    },
  };
  return self;
}

let paymentNonce = 0;

/** What a client does with a 402: reads the requirements and signs a (mock) payment for the first one (a new one each call, as real signed transfers are). */
export function payFor(paymentRequired: Response, options: { payer?: string; valid?: boolean } = {}): { header: string; requirements: PaymentRequirements } {
  const encoded = paymentRequired.headers.get("payment-required");
  if (!encoded) throw new Error("not a 402 with a PAYMENT-REQUIRED header");
  const required = decodePaymentRequiredHeader(encoded);
  const requirements = required.accepts[0];
  if (!requirements) throw new Error("no requirements");
  const payload: PaymentPayload = {
    x402Version: 2,
    resource: required.resource,
    accepted: requirements,
    payload: { transaction: options.valid === false ? "mock-bad" : "mock-ok", payer: options.payer ?? "0.0.8001", nonce: ++paymentNonce },
    ...(required.extensions ? { extensions: required.extensions } : {}),
  };
  return { header: encodePaymentSignatureHeader(payload), requirements };
}

// ---------------------------------------------------------------- Hedera, admission, ERC-8004, payers

export type MockHedera = HederaOps & {
  /** Messages submitted, per topic. */
  messages: Map<string, Uint8Array[]>;
  /** Topics created, with their memo. */
  topics: Array<{ topicId: string; memo: string; payer: string }>;
  /** Make the account appear (the operator's 25 HBAR). */
  fund(): void;
  funded: boolean;
};

/** Hedera in memory: an account appears when funded, topics get numbers, messages get sequence numbers. */
export function createMockHedera(options: { accountId?: string; fundingTinybars?: bigint; funded?: boolean } = {}): MockHedera {
  const accountId = options.accountId ?? "0.0.7019029";
  let nextTopic = 7_019_030;
  let seconds = 1_796_900_100;
  const self: MockHedera = {
    messages: new Map(),
    topics: [],
    funded: options.funded ?? true,
    fund() {
      self.funded = true;
    },
    async findAccount() {
      return self.funded ? { accountId, balanceTinybars: options.fundingTinybars ?? 2_500_000_000n } : null;
    },
    async findFunding(id) {
      return self.funded && id === accountId ? { txId: "0.0.2-1796900000-000000001", tinybars: options.fundingTinybars ?? 2_500_000_000n, at: 1_796_900_000 } : null;
    },
    async createTopic(payer, memo) {
      const topicId = `0.0.${nextTopic++}`;
      self.topics.push({ topicId, memo, payer });
      self.messages.set(topicId, []);
      return { topicId, txId: `${payer}-${seconds++}-000000000` };
    },
    async submitMessage(payer, topicId, message) {
      const list = self.messages.get(topicId);
      if (!list) throw new Error("no such topic");
      list.push(message);
      return { txId: `${payer}-${seconds++}-000000000`, sequenceNumber: list.length };
    },
  };
  return self;
}

/** `EnclaveRegistry.isAdmitted` in memory. */
export function createMockAdmission(admitted = false): AdmissionReader & { admitted: boolean; reads: number } {
  const self = {
    admitted,
    reads: 0,
    async isAdmitted() {
      self.reads++;
      return self.admitted;
    },
  };
  return self;
}

/** `EnclaveRegistry.operatorOf` / `setOperator` in memory. */
export function createMockRegistryOperator(): RegistryOperatorOps & { operator: string | null; sets: string[] } {
  const self = {
    operator: null as string | null,
    sets: [] as string[],
    async operatorOf() {
      return self.operator;
    },
    async setOperator(operator: string) {
      self.sets.push(operator);
      self.operator = operator.toLowerCase();
      return { txHash: `0x${"0".repeat(63)}4` as `0x${string}` };
    },
  };
  return self;
}

/** The ERC-8004 registries in memory: the registering key owns the identity and is its agent wallet. */
export function createMockErc8004(options: { firstAgentId?: bigint; owner?: string } = {}): Erc8004Ops & {
  registered: string[];
  validationRequests: Array<{ validator: string; agentId: bigint; requestURI: string; requestHash: string }>;
  answers: Array<{ enclaveRegistry: string; requestHash: string; role: string }>;
} {
  let next = options.firstAgentId ?? 212n;
  const wallets = new Map<bigint, string>();
  const self = {
    registered: [] as string[],
    validationRequests: [] as Array<{ validator: string; agentId: bigint; requestURI: string; requestHash: string }>,
    answers: [] as Array<{ enclaveRegistry: string; requestHash: string; role: string }>,
    async register(agentURI: string) {
      self.registered.push(agentURI);
      const agentId = next++;
      if (options.owner) wallets.set(agentId, options.owner);
      return { agentId, txHash: `0x${"0".repeat(63)}1` as `0x${string}` };
    },
    async agentWalletOf(agentId: bigint) {
      return wallets.get(agentId) ?? null;
    },
    async requestValidation(input: { validator: string; agentId: bigint; requestURI: string; requestHash: `0x${string}` }) {
      self.validationRequests.push(input);
      return { txHash: `0x${"0".repeat(63)}2` as `0x${string}` };
    },
    async answerValidation(input: { enclaveRegistry: string; requestHash: `0x${string}`; role: string }) {
      self.answers.push(input);
      return { txHash: `0x${"0".repeat(63)}3` as `0x${string}` };
    },
  };
  return self;
}

/** A payer directory from a fixed table (`0.0.x` → EVM address). */
export function createMockPayers(table: Record<string, string> = { "0.0.8001": "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" }): PayerDirectory {
  return {
    async evmAddressOf(accountId) {
      return table[accountId] ?? null;
    },
    async accountIdOf(evmAddress) {
      return Object.entries(table).find(([, evm]) => evm.toLowerCase() === evmAddress.toLowerCase())?.[0] ?? null;
    },
  };
}

// ---------------------------------------------------------------- a whole machine, offline

export type TestMachineOptions = {
  role?: string;
  /** The fake TEE (a mock attester with a given app-compose, for example). */
  attester?: TeeAttester;
  config?: Partial<MachineConfig>;
  keys?: MachineKeys;
  admitted?: boolean;
  funded?: boolean;
  facilitators?: MockFacilitator[];
  logSink?: (line: string) => void;
  now?: () => number;
};

export type TestMachine = {
  machine: Machine;
  facilitator: MockFacilitator;
  facilitators: MockFacilitator[];
  hedera: MockHedera;
  admission: ReturnType<typeof createMockAdmission>;
  erc8004: ReturnType<typeof createMockErc8004>;
  registry: ReturnType<typeof createMockRegistryOperator>;
  payers: PayerDirectory;
  /** Runs the boot (funding, ledger topic, admission, identity) to its end. */
  boot(): Promise<void>;
};

/** A machine with every network edge faked: a mock TEE, facilitator, Hedera, registries. */
export async function createTestMachine(options: TestMachineOptions = {}): Promise<TestMachine> {
  const keys = options.keys ?? (await createMachineKeys());
  const facilitators = options.facilitators ?? [createMockFacilitator()];
  const hedera = createMockHedera({ funded: options.funded ?? true });
  const admission = createMockAdmission(options.admitted ?? true);
  const erc8004 = createMockErc8004({ owner: keys.address });
  const registry = createMockRegistryOperator();
  const payers = createMockPayers();
  const log = createLogger({ sink: options.logSink ?? (() => {}) });
  const machine = await Machine.create(
    {
      role: options.role ?? "inference",
      imageVersion: "0.1.0-test",
      publicUrl: "https://machine.example",
      enclaveRegistry: "0x00000000000000000000000000000000006b1a01",
      identity: { name: `${BRAND.displayName} test machine`, description: "A sealed machine in a test.", services: [{ name: "x402", endpoint: "https://machine.example/sealed/v1" }] },
      pollMs: { funding: 5, admission: 5, retry: 5 },
      ...options.config,
    },
    {
      keys,
      attester: options.attester ?? createMockAttester(),
      hedera,
      admission,
      erc8004,
      registry,
      payments: new PaymentGate({ facilitators, payTo: () => machine.payTo, log }),
      payers,
      log,
      ...(options.now ? { now: options.now } : {}),
    },
  );
  return {
    machine,
    facilitator: facilitators[0]!,
    facilitators,
    hedera,
    admission,
    erc8004,
    registry,
    payers,
    async boot() {
      await machine.start();
      await machine.ledger.flush();
    },
  };
}

/** The x402 requirements of a 402 answer (its `PAYMENT-REQUIRED` header, decoded). */
export function readPaymentRequired(response: Response) {
  const encoded = response.headers.get("payment-required");
  if (!encoded) throw new Error("not a 402 with a PAYMENT-REQUIRED header");
  return decodePaymentRequiredHeader(encoded);
}
