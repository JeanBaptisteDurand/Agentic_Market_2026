/**
 * The public reads of the fleet tools: vault state (`eth_call` through Hashio, then thirdweb: no
 * keyed URL on the user's machine), allowances, balances and topics (the mirror node), the fleet
 * host's admission (`EnclaveRegistry`). Behind one interface, so the tools are tested offline.
 */
import { decodeEventLog, hexToBytes, toEventSelector, type Hex } from "viem";
import { decodeFunctionResult, encodeFunctionData, type Abi } from "viem";
import type { AssembleResult, JsonRpcClient, MirrorNodeClient } from "@am/sdk";
import { CHAINLINK_LATEST_ABI, ENCLAVE_REGISTRY_READ_ABI, SAUCERSWAP_QUOTE_ABI, VAULT_OWNER_ABI } from "./abi.ts";
import type { Address } from "./ownerChain.ts";

export type VaultView = {
  owner: Address;
  agent: Address;
  guardian: Address;
  paused: boolean;
  killed: boolean;
  endsAt: number;
  isStopped: boolean;
  policy: Hex;
};

export type FleetReads = {
  vault(vault: Address): Promise<VaultView>;
  tokenLimit(vault: Address, token: Address): Promise<{ listed: boolean; dailyCap: bigint; maxPerOp: bigint; spent: bigint }>;
  topUp(vault: Address): Promise<{ cap: bigint; spent: bigint }>;
  /** `requestOf(id)`: `agent` is the key that asked (only it can use the approval). */
  request(vault: Address, id: bigint): Promise<{ action: number; token: Address; amount: bigint; approvedUntil: number; executed: boolean; requestedAt: number; agent: Address; terms: Hex }>;
  /**
   * The terms of a large swap request, from its `LargeSwapRequested` event (mirror node); null when
   * not found among the vault's recent requests. `requestOf(id).terms` is their hash.
   */
  swapRequest(vault: Address, id: bigint): Promise<{ venue: number; path: Hex; amountOutMin: bigint } | null>;
  /** `pendingRequestOf(action)`: the only request of that action the owner can approve (0 = none). */
  pendingRequest(vault: Address, action: number): Promise<bigint>;
  /** What remains of the owner's HIP-336 allowance to `spenderId` for `tokenId` (0 when none). */
  allowance(ownerId: string, spenderId: string, tokenId: string): Promise<bigint>;
  account(idOrAddress: string): Promise<{ accountId: string; hbarTinybars: bigint; tokens: Map<string, bigint> } | null>;
  /** A contract's `0.0.x` id from its EVM address (mirror node); null if unknown. */
  contractId(address: Address): Promise<string | null>;
  topic(topicId: string, afterTimestamp?: string): Promise<AssembleResult>;
  isAdmitted(address: string, role: string): Promise<boolean>;
  admission(address: string, role: string): Promise<{ hpkeKey: Hex; admittedAt: number; expiresAt: number }>;
  /** Chainlink HBAR/USD now (8 decimals); null if unreadable. */
  chainlinkPrice(): Promise<bigint | null>;
  /**
   * What a SaucerSwap route gives now for `amountIn` (WHBAR base units out), on the exact `path`
   * the vault takes (V2: QuoterV2 `quoteExactInput`; V1: `getAmountsOut`); null when it does not
   * quote (the pool or the venue is missing, or it answers 0). The price floor comes from it.
   */
  quote(venue: "V2" | "V1", path: Hex, amountIn: bigint): Promise<bigint | null>;
  /** The key the mirror node shows for an account (launch signatures); null if the account does not exist. */
  ownerKey(accountId: string): Promise<OwnerAccountKey | null>;
};

/** An account's key on the mirror node. `other`: a key list, a threshold key, or none. */
export type OwnerAccountKey = { keyType: "ecdsa" | "ed25519" | "other"; publicKey: string | null };

/** The mirror node's `key` of an account (`{ _type, key }`); null for a deleted or unknown one. */
export function ownerKeyFromMirror(json: unknown): OwnerAccountKey | null {
  if (typeof json !== "object" || json === null) return null;
  const a = json as { key?: { _type?: unknown; key?: unknown } | null; deleted?: unknown };
  if (a.deleted === true) return null;
  const key = typeof a.key?.key === "string" ? a.key.key.toLowerCase() : null;
  if (a.key?._type === "ECDSA_SECP256K1" && key !== null && /^0[23][0-9a-f]{64}$/.test(key)) return { keyType: "ecdsa", publicKey: key };
  if (a.key?._type === "ED25519" && key !== null && /^[0-9a-f]{64}$/.test(key)) return { keyType: "ed25519", publicKey: key };
  return { keyType: "other", publicKey: null };
}

async function view<T>(rpc: JsonRpcClient, to: Address, abi: Abi, functionName: string, args: readonly unknown[] = []): Promise<T> {
  const data = encodeFunctionData({ abi, functionName, args } as never) as Hex;
  const result = await rpc.ethCall({ to, data });
  return decodeFunctionResult({ abi, functionName, data: result, args } as never) as T;
}

const low = (a: string) => a.toLowerCase() as Address;

const LARGE_SWAP_REQUESTED = toEventSelector("LargeSwapRequested(uint256,uint8,bytes,uint256)");

export function createFleetReads(options: {
  rpc: JsonRpcClient;
  mirror: MirrorNodeClient;
  enclaveRegistry: Address | null;
  chainlink: Address;
  /** SaucerSwap QuoterV2 and the V1 router (deployments' `external.saucerswap`); null: no quotes. */
  saucerswap?: { quoterV2: Address; routerV1: Address } | null;
}): FleetReads {
  const { rpc, mirror } = options;
  const v = <T>(to: Address, fn: string, args: readonly unknown[] = []) => view<T>(rpc, to, VAULT_OWNER_ABI as Abi, fn, args);
  const registry = (): Address => {
    if (options.enclaveRegistry === null) throw new Error("EnclaveRegistry is not in the deployments yet");
    return options.enclaveRegistry;
  };
  return {
    async vault(vault) {
      const [owner, agent, guardian, paused, killed, endsAt, isStopped, policy] = await Promise.all([
        v<string>(vault, "owner"),
        v<string>(vault, "agent"),
        v<string>(vault, "guardian"),
        v<boolean>(vault, "paused"),
        v<boolean>(vault, "killed"),
        v<bigint>(vault, "endsAt"),
        v<boolean>(vault, "isStopped"),
        v<string>(vault, "policyOf"),
      ]);
      return { owner: low(owner), agent: low(agent), guardian: low(guardian), paused, killed, endsAt: Number(endsAt), isStopped, policy: low(policy) as Hex };
    },
    async tokenLimit(vault, token) {
      const [[listed, dailyCap, maxPerOp], spent] = await Promise.all([
        v<readonly [boolean, bigint, bigint]>(vault, "limitOf", [token]),
        v<bigint>(vault, "spentInWindow", [token]),
      ]);
      return { listed, dailyCap, maxPerOp, spent };
    },
    async topUp(vault) {
      const [cap, spent] = await Promise.all([v<bigint>(vault, "topUpDailyCap"), v<bigint>(vault, "topUpSpentInWindow")]);
      return { cap, spent };
    },
    async request(vault, id) {
      const r = await v<{ action: number; token: string; to: string; amount: bigint; requestedAt: bigint; approvedUntil: bigint; executed: boolean; agent: string; terms: Hex }>(vault, "requestOf", [id]);
      return { action: r.action, token: low(r.token), amount: r.amount, approvedUntil: Number(r.approvedUntil), executed: r.executed, requestedAt: Number(r.requestedAt), agent: low(r.agent), terms: r.terms };
    },
    async swapRequest(vault, id) {
      // A request waits at most 1 hour: it is among the vault's latest swap requests.
      const logs = await mirror.getContractLogs(vault, { topic0: LARGE_SWAP_REQUESTED, order: "desc", limit: 50 });
      for (const log of logs) {
        try {
          const e = decodeEventLog({ abi: VAULT_OWNER_ABI, eventName: "LargeSwapRequested", topics: log.topics as [Hex, ...Hex[]], data: log.data as Hex });
          if (e.args.id === id) return { venue: e.args.venue, path: e.args.path, amountOutMin: e.args.amountOutMin };
        } catch {
          // another shape: skipped
        }
      }
      return null;
    },
    pendingRequest: (vault, action) => v<bigint>(vault, "pendingRequestOf", [action]),
    async allowance(ownerId, spenderId, tokenId) {
      const list = await mirror.getTokenAllowances(ownerId, { spenderId, tokenId });
      return list[0]?.amount ?? 0n;
    },
    async account(idOrAddress) {
      const a = await mirror.getAccount(idOrAddress);
      if (a === null || a.deleted) return null;
      return { accountId: a.account, hbarTinybars: a.balanceTinybars, tokens: new Map(a.tokens.map((t) => [t.tokenId, t.balance])) };
    },
    async contractId(address) {
      const json = (await mirror.getJson(`/api/v1/contracts/${address}`)) as { contract_id?: string } | null;
      return json?.contract_id ?? null;
    },
    topic: (topicId, afterTimestamp) => mirror.readTopic(topicId, afterTimestamp === undefined ? {} : { afterTimestamp }),
    isAdmitted: (address, role) => view<boolean>(rpc, registry(), ENCLAVE_REGISTRY_READ_ABI as Abi, "isAdmitted", [address, role]),
    async admission(address, role) {
      const a = await view<{ hpkeKey: string; admittedAt: bigint; expiresAt: bigint }>(rpc, registry(), ENCLAVE_REGISTRY_READ_ABI as Abi, "admissionOf", [address, role]);
      return { hpkeKey: low(a.hpkeKey) as Hex, admittedAt: Number(a.admittedAt), expiresAt: Number(a.expiresAt) };
    },
    async quote(venue, path, amountIn) {
      const venues = options.saucerswap ?? null;
      if (venues === null) return null;
      try {
        if (venue === "V2") {
          const [out] = await view<readonly [bigint, unknown, unknown, bigint]>(rpc, venues.quoterV2, SAUCERSWAP_QUOTE_ABI as Abi, "quoteExactInput", [path, amountIn]);
          return out > 0n ? out : null;
        }
        const tokens = (path.slice(2).match(/.{40}/g) ?? []).map((t) => `0x${t}` as Address);
        const amounts = await view<readonly bigint[]>(rpc, venues.routerV1, SAUCERSWAP_QUOTE_ABI as Abi, "getAmountsOut", [amountIn, tokens]);
        const out = amounts[amounts.length - 1];
        return out !== undefined && out > 0n ? out : null;
      } catch {
        return null;
      }
    },
    async ownerKey(accountId) {
      return ownerKeyFromMirror(await mirror.getJson(`/api/v1/accounts/${accountId}?transactions=false`));
    },
    async chainlinkPrice() {
      try {
        const [, answer] = await view<readonly [bigint, bigint, bigint, bigint, bigint]>(rpc, options.chainlink, CHAINLINK_LATEST_ABI as Abi, "latestRoundData");
        return answer > 0n ? answer : null;
      } catch {
        return null;
      }
    },
  };
}

/** The host's admitted HPKE key as bytes, for the sealed client. */
export function hostKeyReads(reads: FleetReads) {
  return {
    isAdmitted: (address: string, role: string) => reads.isAdmitted(address, role),
    async admittedHpkeKey(address: string, role: string) {
      return hexToBytes((await reads.admission(address, role)).hpkeKey);
    },
  };
}
