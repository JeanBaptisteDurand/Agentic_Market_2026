/**
 * The machine's ERC-8004 identity (spec S2 § 1, steps 6 and 7; ARCHITECTURE § 5.8):
 * - P0: the machine key calls `register(agentURI)` on the identity registry
 *   `0x8004A818BFB912233c491871b3d84c89A494BD9e`. It owns the identity, so its `agentWallet`
 *   (set to the owner at registration, EIP-8004) is its own address, i.e. its x402 `payTo`
 *   (I16). The registration file is served by the machine at `/.well-known/agent-registration.json`.
 * - P1: the machine asks for the "tee-attestation" verdict: `validationRequest(EnclaveRegistry,
 *   agentId, requestURI, requestHash)` on the validation registry, then calls
 *   `EnclaveRegistry.answerValidation(requestHash, role)`, which answers only while the key is
 *   admitted (anyone may call it; the verdict is written by the contract).
 *
 * The deployed identity registry has `getMetadata(id, "agentWallet")` (20 raw bytes) and no
 * `getAgentWallet` (contracts journal, 3/12): both are tried. Network calls sit behind
 * `Erc8004Ops`, so tests stay offline.
 */
import { canonicalJsonBytes, ERC8004_REGISTRATION_TYPE, Erc8004RegistrationSchema, HEDERA_TESTNET_EXTERNAL, testnetRegistration, type Erc8004Registration } from "@am/sdk";
import { createPublicClient, createWalletClient, fallback, http, keccak256, parseAbi, parseEventLogs, type Hex } from "viem";
import { hederaTestnet } from "viem/chains";
import { estimateGasLimit } from "./gas.ts";
import type { MachineKeys } from "./keys.ts";

export const ERC8004_IDENTITY_ABI = parseAbi([
  "function register(string agentURI) returns (uint256 agentId)",
  "function getAgentWallet(uint256 agentId) view returns (address)",
  "function getMetadata(uint256 agentId, string metadataKey) view returns (bytes)",
  "function ownerOf(uint256 agentId) view returns (address)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
]);

export const ERC8004_VALIDATION_ABI = parseAbi([
  "function validationRequest(address validatorAddress, uint256 agentId, string requestURI, bytes32 requestHash)",
  "function getValidationStatus(bytes32 requestHash) view returns (address validatorAddress, uint256 agentId, uint8 response, bytes32 responseHash, string tag, uint256 lastUpdate)",
]);

export const ENCLAVE_REGISTRY_VALIDATION_ABI = parseAbi(["function answerValidation(bytes32 requestHash, string role)"]);

export interface Erc8004Ops {
  /** `register(agentURI)` signed by the machine key; the new identity's id. */
  register(agentURI: string): Promise<{ agentId: bigint; txHash: Hex }>;
  /** The identity's agent wallet (null if unset). */
  agentWalletOf(agentId: bigint): Promise<string | null>;
  /** `validationRequest` signed by the machine key (the identity's owner). */
  requestValidation(input: { validator: string; agentId: bigint; requestURI: string; requestHash: Hex }): Promise<{ txHash: Hex }>;
  /** `EnclaveRegistry.answerValidation(requestHash, role)`: the contract writes the verdict if the key is admitted. */
  answerValidation(input: { enclaveRegistry: string; requestHash: Hex; role: string }): Promise<{ txHash: Hex }>;
}

export type RegistrationInput = {
  name: string;
  description: string;
  image?: string;
  /** x402 endpoint, our MCP, the machine's page… */
  services: Array<{ name: string; endpoint: string; version?: string }>;
  agentId: bigint | null;
};

/** The registration file (`/.well-known/agent-registration.json`), in the sdk's schema. */
export function registrationFile(input: RegistrationInput): Erc8004Registration {
  return Erc8004RegistrationSchema.parse({
    type: ERC8004_REGISTRATION_TYPE,
    name: input.name,
    description: input.description,
    image: input.image ?? "",
    services: input.services,
    x402Support: true,
    active: true,
    registrations: input.agentId === null ? [] : [testnetRegistration(input.agentId)],
    supportedTrust: ["tee-attestation", "reputation"],
  });
}

/**
 * The hash of a validation request: keccak256 of the canonical JSON of what is asked
 * (`{ v, address, role, quoteHash, requestedAt }`), so each request (one per admission) is unique.
 */
export function validationRequestHash(input: { address: string; role: string; quoteHash: Hex; requestedAt: number }): Hex {
  return keccak256(canonicalJsonBytes({ v: 1, address: input.address.toLowerCase(), role: input.role, quoteHash: input.quoteHash, requestedAt: input.requestedAt }));
}

/** The real one: viem through a Hedera JSON-RPC relay, transactions signed by the machine key. */
export function createErc8004Ops(options: {
  keys: MachineKeys;
  /** JSON-RPC relays in order (Hashio first; a keyed backup stays in the encrypted environment). */
  rpcUrls: readonly string[];
  identity?: string;
  validation?: string;
}): Erc8004Ops {
  const identity = (options.identity ?? HEDERA_TESTNET_EXTERNAL.erc8004.identity) as Hex;
  const validation = (options.validation ?? HEDERA_TESTNET_EXTERNAL.erc8004.validation) as Hex;
  if (options.rpcUrls.length === 0) throw new Error("at least one JSON-RPC relay is needed");
  const transport = fallback(options.rpcUrls.map((url) => http(url, { timeout: 60_000 })));
  const publicClient = createPublicClient({ chain: hederaTestnet, transport });
  const walletClient = createWalletClient({ account: options.keys.account, chain: hederaTestnet, transport });
  const own = options.keys.address;

  return {
    async register(agentURI) {
      const call = { address: identity, abi: ERC8004_IDENTITY_ABI, functionName: "register", args: [agentURI] } as const;
      const txHash = await walletClient.writeContract({ ...call, gas: await estimateGasLimit(publicClient, { ...call, account: options.keys.account }) });
      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, timeout: 120_000 });
      if (receipt.status !== "success") throw new Error("register reverted");
      const registered = parseEventLogs({ abi: ERC8004_IDENTITY_ABI, logs: receipt.logs, eventName: "Registered" }).find((l) => l.args.owner.toLowerCase() === own);
      if (registered) return { agentId: registered.args.agentId, txHash };
      const minted = parseEventLogs({ abi: ERC8004_IDENTITY_ABI, logs: receipt.logs, eventName: "Transfer" }).find((l) => l.args.to.toLowerCase() === own);
      if (minted) return { agentId: minted.args.tokenId, txHash };
      throw new Error("register emitted no identity for this key");
    },
    async agentWalletOf(agentId) {
      try {
        const wallet = await publicClient.readContract({ address: identity, abi: ERC8004_IDENTITY_ABI, functionName: "getAgentWallet", args: [agentId] });
        return /^0x0{40}$/i.test(wallet) ? null : wallet.toLowerCase();
      } catch {
        const raw = await publicClient.readContract({ address: identity, abi: ERC8004_IDENTITY_ABI, functionName: "getMetadata", args: [agentId, "agentWallet"] });
        return /^0x[0-9a-fA-F]{40}$/.test(raw) && !/^0x0{40}$/i.test(raw) ? raw.toLowerCase() : null;
      }
    },
    async requestValidation(input) {
      const call = {
        address: validation,
        abi: ERC8004_VALIDATION_ABI,
        functionName: "validationRequest",
        args: [input.validator as Hex, input.agentId, input.requestURI, input.requestHash],
      } as const;
      const txHash = await walletClient.writeContract({ ...call, gas: await estimateGasLimit(publicClient, { ...call, account: options.keys.account }) });
      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, timeout: 120_000 });
      if (receipt.status !== "success") throw new Error("validationRequest reverted");
      return { txHash };
    },
    async answerValidation(input) {
      const call = {
        address: input.enclaveRegistry as Hex,
        abi: ENCLAVE_REGISTRY_VALIDATION_ABI,
        functionName: "answerValidation",
        args: [input.requestHash, input.role],
      } as const;
      const txHash = await walletClient.writeContract({ ...call, gas: await estimateGasLimit(publicClient, { ...call, account: options.keys.account }) });
      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, timeout: 120_000 });
      if (receipt.status !== "success") throw new Error("answerValidation reverted");
      return { txHash };
    },
  };
}
