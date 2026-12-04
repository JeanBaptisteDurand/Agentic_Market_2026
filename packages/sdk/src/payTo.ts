/**
 * The `payTo` check (invariant I16, spec S3 § 2): before paying a machine (the gateway, a
 * skill), the bridge and the MCP accept a 402 payment requirement only if its `payTo` is a
 * key admitted now in `EnclaveRegistry` for the expected role, and is the `agentWallet` of
 * the machine's ERC-8004 identity. Otherwise: refuse with a reason, and sign nothing.
 *
 * On Hedera, x402's `payTo` is usually an account id (`0.0.x`); it may also be an EVM
 * address alias. An account id is resolved to its EVM address through the mirror node.
 * Any failed read refuses the payment (fail closed).
 */
import { decodeFunctionResult, encodeFunctionData, parseAbi, type Hex } from "viem";
import { PaidRoleSchema } from "./contracts/primitives.ts";
import { fromLongZeroAddress, isEntityId } from "./ids.ts";
import { JsonRpcError, type JsonRpcClient } from "./jsonRpc.ts";
import type { MirrorNodeClient } from "./mirrorNode.ts";

/** The three reads the check needs; the adapters below implement them on chain. */
export type PayToReads = {
  /** The EVM address of a Hedera account (mirror node `evm_address`); null if there is no such account. */
  evmAddressOf(accountId: string): Promise<string | null>;
  /** `EnclaveRegistry.isAdmitted(address, role)`: admitted for this role and not expired, now. */
  isAdmitted(address: string, role: string): Promise<boolean>;
  /** ERC-8004 `getAgentWallet(agentId)`; null or the zero address when unset. */
  agentWalletOf(agentId: bigint): Promise<string | null>;
};

export type PayToInput = {
  /** The `payTo` of the 402 answer, as given (`0.0.x` or `0x…`). */
  payTo: string;
  /** The role expected for this seller: `inference` (the gateway) or `skill:<id>`. */
  role: string;
  /** The ERC-8004 identity the machine claims (from its `/attestation` or the 402's extra data); verified here. */
  agentId: bigint | number | string | null;
};

export type PayToRefusal =
  | "invalid-pay-to"
  | "invalid-role"
  | "unknown-account"
  | "not-admitted"
  | "no-agent-id"
  | "no-agent-wallet"
  | "wallet-mismatch"
  | "lookup-failed";

export type PayToDecision =
  | { ok: true; address: `0x${string}` }
  | { ok: false; reason: PayToRefusal; message: string };

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const refuse = (reason: PayToRefusal, message: string): PayToDecision => ({ ok: false, reason, message: `payment refused, nothing signed: ${message}` });

function toAgentId(value: PayToInput["agentId"]): bigint | null {
  if (value === null) return null;
  if (typeof value === "bigint") return value >= 0n ? value : null;
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
  return /^(0|[1-9]\d{0,77})$/.test(value) ? BigInt(value) : null;
}

export async function checkPayTo(input: PayToInput, reads: PayToReads): Promise<PayToDecision> {
  if (!PaidRoleSchema.safeParse(input.role).success) return refuse("invalid-role", `unknown role ${JSON.stringify(input.role)}`);
  try {
    // 1. Which EVM address will receive the money?
    let address: string | null;
    if (isEntityId(input.payTo)) {
      address = await reads.evmAddressOf(input.payTo);
      if (address === null) return refuse("unknown-account", `${input.payTo} is not a Hedera account`);
    } else if (/^0x[0-9a-fA-F]{40}$/.test(input.payTo)) {
      const longZeroId = fromLongZeroAddress(input.payTo);
      address = longZeroId === null ? input.payTo : await reads.evmAddressOf(longZeroId);
      if (address === null) return refuse("unknown-account", `${input.payTo} is not a Hedera account`);
    } else {
      return refuse("invalid-pay-to", "payTo is neither an account id nor an EVM address (its value is not quoted: it comes from the machine)");
    }
    const payee = address.toLowerCase() as `0x${string}`;

    // 2. Is that key admitted now, for this role?
    if (!(await reads.isAdmitted(payee, input.role))) {
      return refuse("not-admitted", `${input.payTo} is not a machine admitted now for ${input.role}`);
    }

    // 3. Is it the agentWallet of the machine's ERC-8004 identity?
    const agentId = toAgentId(input.agentId);
    if (agentId === null) return refuse("no-agent-id", "the machine gave no valid ERC-8004 identity");
    const wallet = await reads.agentWalletOf(agentId);
    if (wallet === null || wallet.toLowerCase() === ZERO_ADDRESS) {
      return refuse("no-agent-wallet", `ERC-8004 identity ${agentId} has no agent wallet`);
    }
    if (wallet.toLowerCase() !== payee) {
      return refuse("wallet-mismatch", `payTo is not the agent wallet of ERC-8004 identity ${agentId}`);
    }
    return { ok: true, address: payee };
  } catch {
    return refuse("lookup-failed", "the admission or the identity could not be read");
  }
}

/** `EnclaveRegistry.isAdmitted(address, string)` as spec S1 § 1 names it (lane A's ABI is the reference). */
export const ENCLAVE_REGISTRY_READ_ABI = parseAbi(["function isAdmitted(address key, string role) view returns (bool)"]);

/**
 * ERC-8004 Identity Registry (EIP-8004): `getAgentWallet`, and `getMetadata(agentId, "agentWallet")`
 * (20 raw bytes), which the registry also answers. Both read the same wallet on testnet
 * (checked on 2026-12-03); the registry is an upgradeable proxy, so we read the second one
 * when the first reverts.
 */
export const ERC8004_IDENTITY_READ_ABI = parseAbi([
  "function getAgentWallet(uint256 agentId) view returns (address)",
  "function getMetadata(uint256 agentId, string metadataKey) view returns (bytes)",
]);

/**
 * The reads on Hedera: the mirror node for account addresses, `eth_call` through the relay
 * for `EnclaveRegistry` and the ERC-8004 identity registry.
 */
export function payToReadsFromChain(options: {
  rpc: JsonRpcClient;
  mirror: Pick<MirrorNodeClient, "getEvmAddress">;
  enclaveRegistry: string;
  identityRegistry: string;
}): PayToReads {
  return {
    evmAddressOf: (accountId) => options.mirror.getEvmAddress(accountId),
    async isAdmitted(address, role) {
      const data = encodeFunctionData({ abi: ENCLAVE_REGISTRY_READ_ABI, functionName: "isAdmitted", args: [address as Hex, role] });
      const result = await options.rpc.ethCall({ to: options.enclaveRegistry, data });
      return decodeFunctionResult({ abi: ENCLAVE_REGISTRY_READ_ABI, functionName: "isAdmitted", data: result });
    },
    async agentWalletOf(agentId) {
      let wallet: string;
      try {
        const data = encodeFunctionData({ abi: ERC8004_IDENTITY_READ_ABI, functionName: "getAgentWallet", args: [agentId] });
        const result = await options.rpc.ethCall({ to: options.identityRegistry, data });
        wallet = decodeFunctionResult({ abi: ERC8004_IDENTITY_READ_ABI, functionName: "getAgentWallet", data: result });
      } catch (error) {
        if (!(error instanceof JsonRpcError)) throw error;
        // The function reverted (an upgraded registry without it): read the reserved metadata key instead.
        const data = encodeFunctionData({ abi: ERC8004_IDENTITY_READ_ABI, functionName: "getMetadata", args: [agentId, "agentWallet"] });
        const result = await options.rpc.ethCall({ to: options.identityRegistry, data });
        const raw = decodeFunctionResult({ abi: ERC8004_IDENTITY_READ_ABI, functionName: "getMetadata", data: result });
        if (!/^0x[0-9a-fA-F]{40}$/.test(raw)) return null;
        wallet = raw;
      }
      return wallet.toLowerCase() === ZERO_ADDRESS ? null : wallet.toLowerCase();
    },
  };
}
