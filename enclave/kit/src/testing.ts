/**
 * Test doubles for the machines' network edges (`@am/enclave-kit/testing`): an x402 facilitator,
 * a payer that answers a 402, the Hedera account and HCS calls, the chain reads. Nothing here
 * talks to a network. Used by the kit's, the gateway's and the deploy package's tests.
 */
import { createServer } from "node:http";
import { keccak256, parseTransaction, toHex, type Hex } from "viem";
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
import type { SettlementLookup } from "./settlementLookup.ts";
import { PaymentGate, X402_NETWORK } from "./x402.ts";

export type MockFacilitator = FacilitatorClient & {
  verified: PaymentPayload[];
  settled: PaymentPayload[];
  /** Make the next settlements fail (`true`) or succeed. */
  failSettlement: boolean;
  /** Make `/supported` fail, as an unreachable facilitator does. */
  down: boolean;
};

/** A facilitator that accepts any payload whose `payload.transaction` is `mock-ok`, or that `payFor` marked `mockOk` (a real signed transfer in a test). */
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
      const p = payload.payload as { transaction?: unknown; payer?: unknown; mockOk?: unknown };
      if (p.transaction !== "mock-ok" && p.mockOk !== true) return { isValid: false, invalidReason: "invalid_transaction" };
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

/**
 * What a client does with a 402: reads the requirements and signs a (mock) payment for the first
 * one (a new one each call, as real signed transfers are). `transaction`: a real signed Hedera
 * transfer (base64) to carry instead of `mock-ok`, which the mock facilitator accepts too.
 */
export function payFor(paymentRequired: Response, options: { payer?: string; valid?: boolean; transaction?: string } = {}): { header: string; requirements: PaymentRequirements } {
  const encoded = paymentRequired.headers.get("payment-required");
  if (!encoded) throw new Error("not a 402 with a PAYMENT-REQUIRED header");
  const required = decodePaymentRequiredHeader(encoded);
  const requirements = required.accepts[0];
  if (!requirements) throw new Error("no requirements");
  const payload: PaymentPayload = {
    x402Version: 2,
    resource: required.resource,
    accepted: requirements,
    payload: {
      transaction: options.transaction ?? (options.valid === false ? "mock-bad" : "mock-ok"),
      payer: options.payer ?? "0.0.8001",
      nonce: ++paymentNonce,
      ...(options.transaction !== undefined && options.valid !== false ? { mockOk: true } : {}),
    },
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
  /** Tokens associated with the account (`0.0.x`). */
  associated: Set<string>;
  /** The `TokenAssociateTransaction`s sent (each one paid by the machine). */
  associations: Array<{ accountId: string; tokenId: string; txId: string }>;
  /** Association attempts left to fail (node errors). */
  associateFailures: number;
};

/** Hedera in memory: an account appears when funded, topics get numbers, messages get sequence numbers. */
export function createMockHedera(options: { accountId?: string; fundingTinybars?: bigint; funded?: boolean; associated?: string[]; associateFailures?: number } = {}): MockHedera {
  const accountId = options.accountId ?? "0.0.7019029";
  let nextTopic = 7_019_030;
  let seconds = 1_796_900_100;
  const self: MockHedera = {
    messages: new Map(),
    topics: [],
    funded: options.funded ?? true,
    associated: new Set(options.associated ?? []),
    associations: [],
    associateFailures: options.associateFailures ?? 0,
    fund() {
      self.funded = true;
    },
    async isAssociated(id, tokenId) {
      return id === accountId && self.associated.has(tokenId);
    },
    async associateToken(payer, tokenId) {
      if (self.associateFailures > 0) {
        self.associateFailures--;
        throw new Error("node did not answer");
      }
      const txId = `${payer}-${seconds++}-000000000`;
      self.associations.push({ accountId: payer, tokenId, txId });
      const already = self.associated.has(tokenId);
      self.associated.add(tokenId);
      return { txId, already };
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
  /** The fake Hedera's token associations (B14): already associated, and node errors to answer first. */
  hedera?: { associated?: string[]; associateFailures?: number };
  facilitators?: MockFacilitator[];
  /** The payment gate's look-up of a payer's transaction after a lost facilitator answer (none by default). */
  settlementLookup?: SettlementLookup;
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
  const hedera = createMockHedera({ funded: options.funded ?? true, ...options.hedera });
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
      payments: new PaymentGate({ facilitators, payTo: () => machine.payTo, log, ...(options.settlementLookup ? { settlementLookup: options.settlementLookup } : {}) }),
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

// ---------------------------------------------------------------- a fake JSON-RPC relay

export type FakeRelay = {
  /** `http://127.0.0.1:<port>`: give it as the only relay URL. */
  url: string;
  /** Every raw transaction sent (`eth_sendRawTransaction`), in order. */
  sent: Hex[];
  /** The JSON-RPC methods asked, in order. */
  methods: string[];
  close(): Promise<void>;
};

/**
 * A JSON-RPC relay on 127.0.0.1 (no other network) that answers what viem needs to send a contract
 * call: chain id 296, `eth_estimateGas` with `estimate` (default 38 287, the low estimate the local
 * rehearsal measured), fees, nonce, and a successful receipt (with `logs`) for every raw transaction
 * it is sent. Tests decode `sent` to check the gas limit each write really carries.
 */
export async function startFakeRelay(options: { estimate?: bigint; logs?: (to: Hex | null) => unknown[] } = {}): Promise<FakeRelay> {
  const sent: Hex[] = [];
  const methods: string[] = [];
  const answer = (method: string, params: unknown[]): unknown => {
    switch (method) {
      case "eth_chainId":
        return "0x128";
      case "net_version":
        return "296";
      case "eth_blockNumber":
        return "0x10";
      case "eth_estimateGas":
        return toHex(options.estimate ?? 38_287n);
      case "eth_gasPrice":
      case "eth_maxPriorityFeePerGas":
        return "0x0";
      case "eth_getTransactionCount":
        return toHex(sent.length);
      case "eth_getBlockByNumber":
        return { number: "0x10", hash: `0x${"11".repeat(32)}`, parentHash: `0x${"10".repeat(32)}`, timestamp: "0x6553f100", baseFeePerGas: "0x174876e800", gasLimit: "0xe4e1c0", gasUsed: "0x0", transactions: [] };
      case "eth_sendRawTransaction": {
        const raw = params[0] as Hex;
        sent.push(raw);
        return keccak256(raw);
      }
      case "eth_getTransactionReceipt": {
        const hash = params[0] as Hex;
        const raw = sent.find((r) => keccak256(r) === hash);
        if (!raw) return null;
        const tx = parseTransaction(raw);
        return {
          transactionHash: hash,
          transactionIndex: "0x0",
          blockHash: `0x${"11".repeat(32)}`,
          blockNumber: "0x10",
          from: `0x${"00".repeat(20)}`,
          to: tx.to ?? null,
          cumulativeGasUsed: "0x5208",
          gasUsed: "0x5208",
          effectiveGasPrice: "0x0",
          contractAddress: null,
          logs: options.logs?.(tx.to ?? null) ?? [],
          logsBloom: `0x${"00".repeat(256)}`,
          status: "0x1",
          type: "0x2",
        };
      }
      default:
        throw new Error(`fake relay: ${method} is not served`);
    }
  };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
    req.on("end", () => {
      const one = (call: { id: unknown; method: string; params?: unknown[] }) => {
        methods.push(call.method);
        try {
          return { jsonrpc: "2.0", id: call.id, result: answer(call.method, call.params ?? []) };
        } catch (error) {
          return { jsonrpc: "2.0", id: call.id, error: { code: -32601, message: error instanceof Error ? error.message : "error" } };
        }
      };
      const parsed = JSON.parse(body) as unknown;
      const out = Array.isArray(parsed) ? parsed.map((c) => one(c as never)) : one(parsed as never);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(out));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    sent,
    methods,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** The gas limit a raw transaction carries. */
export function gasOfRawTransaction(raw: Hex): bigint | undefined {
  return parseTransaction(raw).gas;
}
