/**
 * The real edges of the admission script: viem through a Hedera JSON-RPC relay (EnclaveRegistry,
 * ERC-8004), the mirror node, the hiero SDK (HBAR transfer, HCS), `@phala/dcap-qvl` (route C).
 * Keys come from the environment only, are never printed, and are used here only.
 */
import { createMirrorNodeClient, HEDERA_TESTNET, HEDERA_TESTNET_EXTERNAL } from "@am/sdk";
import { ENCLAVE_REGISTRY_VALIDATION_ABI, ERC8004_IDENTITY_ABI, estimateGasLimit, normalizeTransactionId } from "@am/enclave-kit";
import { getCollateralAndVerify } from "@phala/dcap-qvl";
import { AccountId, Client, Hbar, HbarUnit, PrivateKey, TopicMessageSubmitTransaction, TransferTransaction } from "@hiero-ledger/sdk";
import { bytesToHex, createPublicClient, createWalletClient, fallback, http, keccak256, parseAbi, stringToBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet } from "viem/chains";
import type { AdmissionReads, AdmissionSigner, AdmissionWrites, QuoteVerifier } from "./admission.ts";

export const ENCLAVE_REGISTRY_ABI = parseAbi([
  "function admit(bytes quote, string role, address key, bytes32 hpkeKey) returns (uint64 expiresAt)",
  "function admitAttested((address key, string role, bytes32 hpkeKey, bytes32 imageId, bytes32 quoteHash, uint64 hcsTopic, uint64 hcsSequence, uint64 expiresAt, address registry) attested, bytes signature) returns (uint64 expiresAt)",
  "function osAllowed(bytes32 osId) view returns (bool)",
  "function imageAllowedNow(bytes32 roleId, bytes32 imageId) view returns (bool)",
  "function quoteUsed(bytes32 quoteHash) view returns (bool)",
  "function operatorOf(address key) view returns (address)",
  "function withdrawValidation(bytes32 requestHash)",
  "function isAdmitted(address key, string role) view returns (bool)",
  "function admissionOf(address key, string role) view returns ((bytes32 imageId, bytes32 hpkeKey, bytes32 quoteHash, uint64 admittedAt, uint64 expiresAt, uint64 hcsTopic, uint64 hcsSequence, uint8 route))",
]);

/** Route A sends the quote (several KB) in one "jumbo" EVM transaction, ≈ 7 M gas with Automata's verifier. */
export const ADMIT_GAS_LIMIT = 14_000_000n;

function transport(rpcUrls: readonly string[]) {
  if (rpcUrls.length === 0) throw new Error("at least one JSON-RPC relay is needed");
  return fallback(rpcUrls.map((url) => http(url, { timeout: 120_000 })));
}

export function createAdmissionReads(options: { rpcUrls: readonly string[]; enclaveRegistry: Hex; mirrorBaseUrl?: string }): AdmissionReads {
  const client = createPublicClient({ chain: hederaTestnet, transport: transport(options.rpcUrls) });
  const mirror = createMirrorNodeClient({ baseUrl: options.mirrorBaseUrl ?? HEDERA_TESTNET.mirrorNodeUrl });
  const registry = options.enclaveRegistry;
  return {
    osAllowed: (osId) => client.readContract({ address: registry, abi: ENCLAVE_REGISTRY_ABI, functionName: "osAllowed", args: [osId] }),
    imageAllowed: (role, imageId) => client.readContract({ address: registry, abi: ENCLAVE_REGISTRY_ABI, functionName: "imageAllowedNow", args: [keccak256(stringToBytes(role)), imageId] }),
    quoteUsed: (quoteHash) => client.readContract({ address: registry, abi: ENCLAVE_REGISTRY_ABI, functionName: "quoteUsed", args: [quoteHash] }),
    async operatorOf(address) {
      const operator = await client.readContract({ address: registry, abi: ENCLAVE_REGISTRY_ABI, functionName: "operatorOf", args: [address as Hex] });
      return /^0x0{40}$/i.test(operator) ? null : operator.toLowerCase();
    },
    isAdmitted: (address, role) => client.readContract({ address: registry, abi: ENCLAVE_REGISTRY_ABI, functionName: "isAdmitted", args: [address as Hex, role] }),
    async admissionExpiry(address, role) {
      const admission = await client.readContract({ address: registry, abi: ENCLAVE_REGISTRY_ABI, functionName: "admissionOf", args: [address as Hex, role] });
      return Number(admission.expiresAt);
    },
    async accountOf(evmAddress) {
      return (await mirror.getAccount(evmAddress))?.account ?? null;
    },
    async agentWalletOf(agentId) {
      const raw = await client.readContract({ address: HEDERA_TESTNET_EXTERNAL.erc8004.identity, abi: ERC8004_IDENTITY_ABI, functionName: "getMetadata", args: [agentId, "agentWallet"] });
      return /^0x[0-9a-fA-F]{40}$/.test(raw) ? raw.toLowerCase() : null;
    },
  };
}

/** The most one operator transaction of the admission may cost, HBAR (the client's default max fee: a cap). */
export const OPERATOR_MAX_TRANSACTION_FEE_HBAR = 10;

export function createAdmissionWrites(options: {
  rpcUrls: readonly string[];
  enclaveRegistry: Hex;
  /** The operator's Hedera account (`0.0.x`) and ECDSA key (hex): it pays every transaction. */
  operatorId: string;
  operatorKey: string;
  /** The submit key of the `machines` topic (the platform's or the verifier's), when it is not the operator's. */
  machinesTopicKey?: string;
}): AdmissionWrites {
  const operatorKey = PrivateKey.fromStringECDSA(options.operatorKey);
  const topicKey = options.machinesTopicKey ? PrivateKey.fromStringECDSA(options.machinesTopicKey) : null;
  const evm = createWalletClient({ account: privateKeyToAccount(`0x${operatorKey.toStringRaw()}`), chain: hederaTestnet, transport: transport(options.rpcUrls) });
  const reader = createPublicClient({ chain: hederaTestnet, transport: transport(options.rpcUrls) });
  const client = Client.forTestnet();
  client.setOperator(AccountId.fromString(options.operatorId), operatorKey);
  // a cap, not the fee: funding a machine's new EVM address pays its hollow account's creation
  // (≈ 1 HBAR on testnet, December 5, 2026), at the SDK's 1 HBAR default for a transfer
  client.setDefaultMaxTransactionFee(new Hbar(OPERATOR_MAX_TRANSACTION_FEE_HBAR));
  const txId = (id: string): string => normalizeTransactionId(id) ?? id;

  const send = async (hash: Hex): Promise<{ txHash: Hex }> => {
    const receipt = await reader.waitForTransactionReceipt({ hash, timeout: 180_000 });
    if (receipt.status !== "success") throw new Error(`the admission reverted (${hash}): read the reason on HashScan`);
    return { txHash: hash };
  };

  return {
    async fund(evmAddress, tinybars) {
      const response = await new TransferTransaction()
        .addHbarTransfer(AccountId.fromString(options.operatorId), Hbar.from((-tinybars).toString(), HbarUnit.Tinybar))
        .addHbarTransfer(AccountId.fromEvmAddress(0, 0, evmAddress), Hbar.from(tinybars.toString(), HbarUnit.Tinybar))
        .execute(client);
      await response.getReceipt(client);
      return { txId: txId(response.transactionId.toString()) };
    },
    async publish(topicId, message) {
      let tx = new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage(message).setMaxChunks(40).freezeWith(client);
      if (topicKey) tx = await tx.sign(topicKey);
      const responses = await tx.executeAll(client);
      const first = responses[0];
      if (!first) throw new Error("no HCS chunk was sent");
      const receipt = await first.getReceipt(client);
      for (const r of responses.slice(1)) await r.getReceipt(client);
      return { sequenceNumber: Number(receipt.topicSequenceNumber ?? 0), txId: txId(first.transactionId.toString()) };
    },
    async admitRouteA(input) {
      const hash = await evm.writeContract({ address: options.enclaveRegistry, abi: ENCLAVE_REGISTRY_ABI, functionName: "admit", args: [input.quote, input.role, input.address, input.hpkeKey], gas: ADMIT_GAS_LIMIT });
      return send(hash);
    },
    async admitRouteC(input) {
      const call = { address: options.enclaveRegistry, abi: ENCLAVE_REGISTRY_ABI, functionName: "admitAttested", args: [input.attested, input.signature] } as const;
      const hash = await evm.writeContract({ ...call, gas: await estimateGasLimit(reader, { ...call, account: evm.account }) });
      return send(hash);
    },
    close() {
      // the SDK client's 24-hour address-book update timer (set when the client is built, cleared by
      // close()) keeps Node's event loop alive: unclosed, `admit.ts` printed its result and never
      // exited (December 5, 2026)
      client.close();
    },
  };
}

/** `answerValidation` for a machine's pending ERC-8004 request (anyone may send it). */
export async function answerValidation(options: { rpcUrls: readonly string[]; enclaveRegistry: Hex; operatorKey: string; requestHash: Hex; role: string }): Promise<Hex> {
  const key = PrivateKey.fromStringECDSA(options.operatorKey);
  const evm = createWalletClient({ account: privateKeyToAccount(`0x${key.toStringRaw()}`), chain: hederaTestnet, transport: transport(options.rpcUrls) });
  const reader = createPublicClient({ chain: hederaTestnet, transport: transport(options.rpcUrls) });
  const call = { address: options.enclaveRegistry, abi: ENCLAVE_REGISTRY_VALIDATION_ABI, functionName: "answerValidation", args: [options.requestHash, options.role] } as const;
  return evm.writeContract({ ...call, gas: await estimateGasLimit(reader, { ...call, account: evm.account }) });
}

/** `withdrawValidation(requestHash)` (anyone): writes response 0 once the verdict's key is no longer admitted. */
export async function withdrawValidation(options: { rpcUrls: readonly string[]; enclaveRegistry: Hex; operatorKey: string; requestHash: Hex }): Promise<Hex> {
  const key = PrivateKey.fromStringECDSA(options.operatorKey);
  const evm = createWalletClient({ account: privateKeyToAccount(`0x${key.toStringRaw()}`), chain: hederaTestnet, transport: transport(options.rpcUrls) });
  const reader = createPublicClient({ chain: hederaTestnet, transport: transport(options.rpcUrls) });
  const call = { address: options.enclaveRegistry, abi: ENCLAVE_REGISTRY_ABI, functionName: "withdrawValidation", args: [options.requestHash] } as const;
  return evm.writeContract({ ...call, gas: await estimateGasLimit(reader, { ...call, account: evm.account }) });
}

/** Route C: the quote verified to Intel's root with `@phala/dcap-qvl` (Phala's PCCS by default). */
export function createDcapQvlVerifier(options: { pccsUrl?: string } = {}): QuoteVerifier {
  return {
    async verify(quote) {
      const verified = await getCollateralAndVerify(quote, options.pccsUrl);
      const td = verified.report.asTd10() ?? verified.report.asTd15()?.base ?? verified.report.asTd15Ex()?.base.base ?? null;
      if (!td) throw new Error("the verified quote is not a TDX TD report");
      return {
        status: verified.status,
        reportData: bytesToHex(td.reportData),
        measurements: { mrTd: bytesToHex(td.mrTd), rtMr0: bytesToHex(td.rtMr0), rtMr1: bytesToHex(td.rtMr1), rtMr2: bytesToHex(td.rtMr2), rtMr3: bytesToHex(td.rtMr3) },
      };
    },
  };
}

/** Route C: the verifier key (hex, from `VERIFIER_KEY`) that signs admissions. */
export function createAdmissionSigner(verifierKey: string): AdmissionSigner {
  const key = PrivateKey.fromStringECDSA(verifierKey);
  const account = privateKeyToAccount(`0x${key.toStringRaw()}`);
  return {
    address: account.address.toLowerCase() as `0x${string}`,
    signTypedData: (args) => account.signTypedData(args),
  };
}
