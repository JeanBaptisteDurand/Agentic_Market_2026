/**
 * Reads of an `AgentVault` (contracts/src/AgentVault.sol). The host reads the vault's state
 * before every action (paused, killed, past its end date) and the token's window before a spend.
 */
import type { Hex } from "viem";
import { AGENT_VAULT_ABI } from "../abi.ts";
import { lower, readContract, type Address, type EthCall } from "./evm.ts";

export type VaultState = {
  owner: Address;
  /** The registered agent key; the zero address before `registerAgent`. */
  agent: Address;
  guardian: Address;
  paused: boolean;
  killed: boolean;
  /** Unix seconds. */
  endsAt: number;
  /** `isStopped()`: killed, or past the end date. */
  isStopped: boolean;
  /** `policyOf()`: keccak256 of the rules text published in `set-rules`. */
  policy: Hex;
};

export async function readVaultState(ethCall: EthCall, vault: Address): Promise<VaultState> {
  const read = <F extends "owner" | "agent" | "guardian" | "paused" | "killed" | "endsAt" | "isStopped" | "policyOf">(functionName: F) =>
    readContract(ethCall, { address: vault, abi: AGENT_VAULT_ABI, functionName });
  const [owner, agent, guardian, paused, killed, endsAt, isStopped, policy] = await Promise.all([
    read("owner"),
    read("agent"),
    read("guardian"),
    read("paused"),
    read("killed"),
    read("endsAt"),
    read("isStopped"),
    read("policyOf"),
  ]);
  return {
    owner: lower(owner as string),
    agent: lower(agent as string),
    guardian: lower(guardian as string),
    paused: paused as boolean,
    killed: killed as boolean,
    endsAt: Number(endsAt as bigint),
    isStopped: isStopped as boolean,
    policy: (policy as string).toLowerCase() as Hex,
  };
}

/** Only what decides whether the agent may act now (fewer calls than `readVaultState`). */
export async function readVaultGate(ethCall: EthCall, vault: Address): Promise<{ paused: boolean; killed: boolean; isStopped: boolean; agent: Address }> {
  const [paused, killed, isStopped, agent] = await Promise.all([
    readContract(ethCall, { address: vault, abi: AGENT_VAULT_ABI, functionName: "paused" }),
    readContract(ethCall, { address: vault, abi: AGENT_VAULT_ABI, functionName: "killed" }),
    readContract(ethCall, { address: vault, abi: AGENT_VAULT_ABI, functionName: "isStopped" }),
    readContract(ethCall, { address: vault, abi: AGENT_VAULT_ABI, functionName: "agent" }),
  ]);
  return { paused, killed, isStopped, agent: lower(agent) };
}

export type TokenWindow = {
  listed: boolean;
  dailyCap: bigint;
  maxPerOp: bigint;
  /** Spent in the rolling 24 h window. */
  spent: bigint;
  /** What the agent can still spend now (before the per-operation maximum). */
  remaining: bigint;
};

export async function readTokenWindow(ethCall: EthCall, vault: Address, token: Address): Promise<TokenWindow> {
  const [limit, spent, remaining] = await Promise.all([
    readContract(ethCall, { address: vault, abi: AGENT_VAULT_ABI, functionName: "limitOf", args: [token] }),
    readContract(ethCall, { address: vault, abi: AGENT_VAULT_ABI, functionName: "spentInWindow", args: [token] }),
    readContract(ethCall, { address: vault, abi: AGENT_VAULT_ABI, functionName: "remainingInWindow", args: [token] }),
  ]);
  const [listed, dailyCap, maxPerOp] = limit;
  return { listed, dailyCap, maxPerOp, spent, remaining };
}

/**
 * How much `topUp` may send now: the least of what is left of the top-up cap in the window, the
 * top-up token's per-operation maximum and what is left of its daily cap (the vault's own checks).
 */
export async function readTopUpRoom(ethCall: EthCall, vault: Address): Promise<bigint> {
  const [token, cap, spent] = await Promise.all([
    readContract(ethCall, { address: vault, abi: AGENT_VAULT_ABI, functionName: "topUpToken" }),
    readContract(ethCall, { address: vault, abi: AGENT_VAULT_ABI, functionName: "topUpDailyCap" }),
    readContract(ethCall, { address: vault, abi: AGENT_VAULT_ABI, functionName: "topUpSpentInWindow" }),
  ]);
  const window = await readTokenWindow(ethCall, vault, lower(token));
  if (!window.listed) return 0n;
  const left = cap > spent ? cap - spent : 0n;
  return [left, window.maxPerOp, window.remaining].reduce((a, b) => (b < a ? b : a));
}
