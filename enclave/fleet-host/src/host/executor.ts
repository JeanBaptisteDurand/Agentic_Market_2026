/**
 * The only way a recipe's decision reaches the chain. For every action it:
 * 1. refuses a vault function the recipe does not allow (the Sentinel: `pause` only, I17);
 * 2. reads the vault's state just before acting: registered key, not paused, not killed, not past
 *    its end date (`isStopped`);
 * 3. checks the rules locally for a spend (per-operation maximum, what is left of the 24 h cap,
 *    the top-up sub-cap). `fleet_test_vault` skips this step on purpose: "we skip our own check
 *    to show the vault's" (spec S6 § 5);
 * 4. signs with the agent key and sends; a revert comes back as a refusal by the vault (or by the
 *    allowance), with the contract's reason.
 */
import { decodeEventLog, encodeFunctionData, type Hex } from "viem";
import { AGENT_VAULT_ABI, VAULT_VENUE } from "../abi.ts";
import { lower, readContract, type Address } from "../chain/evm.ts";
import { readTokenWindow, readVaultGate } from "../chain/vault.ts";
import type { AgentEvm, EvmOutcome, HostReads } from "../kit.ts";
import { isAllowedVaultFunction, type RecipeAction, type RecipeInfo } from "../../recipes/types.ts";
import type { AgentKey } from "./agentKey.ts";

export const GAS = { swap: 1_500_000n, topUp: 500_000n, pause: 150_000n } as const;

export type ExecutionResult =
  | { status: "done"; outcome: EvmOutcome; amountOut: bigint | null }
  | { status: "refused"; refusedBy: "vault" | "allowance"; reason: string; outcome: EvmOutcome }
  | { status: "blocked"; reason: string };

export class NotAllowedError extends Error {
  override name = "NotAllowedError";
}

/** Which barrier refused a reverted spend: our contract, or the HIP-336 allowance behind it. */
export function refusedByOf(reason: string | null): "vault" | "allowance" {
  if (reason === null) return "vault";
  if (/ALLOWANCE/i.test(reason) || reason.startsWith("TokenCalls:")) return "allowance";
  return "vault";
}

/** `AgentVault: over daily cap` → `refused by vault: over daily cap`. */
export function refusalText(reason: string | null, refusedBy: "vault" | "allowance"): string {
  const cause = (reason ?? "transaction reverted").replace(/^AgentVault:\s*/, "").replace(/^TokenCalls:\s*/, "");
  return `refused by ${refusedBy}: ${cause}`.slice(0, 200);
}

export type ExecuteContext = {
  key: AgentKey;
  /** The vault this agent spends through (for a swap or a top-up). */
  vault: Address | null;
  recipe: Pick<RecipeInfo, "id" | "allowedVaultFunctions">;
  reads: HostReads;
  evm: AgentEvm;
};

function calldata(action: RecipeAction): { data: Hex; gas: bigint } {
  switch (action.fn) {
    case "swap":
      return {
        data: encodeFunctionData({ abi: AGENT_VAULT_ABI, functionName: "swap", args: [action.amountIn, action.minOut, action.path, VAULT_VENUE[action.venue]] }),
        gas: GAS.swap,
      };
    case "topUp":
      return { data: encodeFunctionData({ abi: AGENT_VAULT_ABI, functionName: "topUp", args: [action.amount] }), gas: GAS.topUp };
    case "pause":
      return { data: encodeFunctionData({ abi: AGENT_VAULT_ABI, functionName: "pause" }), gas: GAS.pause };
  }
}

async function localCheck(ctx: ExecuteContext, vault: Address, action: RecipeAction, skipRuleCheck: boolean): Promise<string | null> {
  const { ethCall } = ctx.reads;
  if (action.fn === "pause") {
    const [guardian, paused, killed] = await Promise.all([
      readContract(ethCall, { address: vault, abi: AGENT_VAULT_ABI, functionName: "guardian" }),
      readContract(ethCall, { address: vault, abi: AGENT_VAULT_ABI, functionName: "paused" }),
      readContract(ethCall, { address: vault, abi: AGENT_VAULT_ABI, functionName: "killed" }),
    ]);
    if (lower(guardian) !== ctx.key.address) return "this agent is not the vault's guardian";
    if (paused || killed) return "the vault is already paused or stopped";
    return null;
  }
  // A spend: the vault's state first, every time (even for the vault test).
  const gate = await readVaultGate(ethCall, vault);
  if (gate.agent !== ctx.key.address) return "this agent is not registered in its vault yet";
  if (gate.killed || gate.isStopped) return "the vault is stopped";
  if (gate.paused) return "the vault is paused";
  if (skipRuleCheck) return null;
  if (action.fn === "swap") {
    const window = await readTokenWindow(ethCall, vault, action.tokenIn);
    if (!window.listed) return "the token is not in the vault's rules";
    if (action.amountIn > window.maxPerOp) return "over the per-operation maximum";
    if (action.amountIn > window.remaining) return "over what is left of the daily cap";
    if (action.minOut <= 0n) return "no minimum output";
    return null;
  }
  const [token, cap, spent] = await Promise.all([
    readContract(ethCall, { address: vault, abi: AGENT_VAULT_ABI, functionName: "topUpToken" }),
    readContract(ethCall, { address: vault, abi: AGENT_VAULT_ABI, functionName: "topUpDailyCap" }),
    readContract(ethCall, { address: vault, abi: AGENT_VAULT_ABI, functionName: "topUpSpentInWindow" }),
  ]);
  if (spent + action.amount > cap) return "over the top-up cap";
  const window = await readTokenWindow(ethCall, vault, lower(token));
  if (action.amount > window.maxPerOp || action.amount > window.remaining) return "over the token's cap";
  return null;
}

/** Runs one action through the guard, the local check and the vault. Throws `NotAllowedError` for a forbidden function. */
export async function executeAction(ctx: ExecuteContext, action: RecipeAction, options: { skipRuleCheck?: boolean } = {}): Promise<ExecutionResult> {
  if (!isAllowedVaultFunction(ctx.recipe, action.fn)) {
    throw new NotAllowedError(`the ${ctx.recipe.id} recipe may not call ${action.fn}`);
  }
  const vault = action.fn === "pause" ? action.vault : ctx.vault;
  if (vault === null) return { status: "blocked", reason: "this agent has no vault" };
  const blocked = await localCheck(ctx, vault, action, options.skipRuleCheck === true);
  if (blocked !== null) return { status: "blocked", reason: blocked };
  const { data, gas } = calldata(action);
  const outcome = await ctx.evm.send(ctx.key, { to: vault, data, gas });
  if (outcome.status === "reverted") {
    const refusedBy = refusedByOf(outcome.revertReason);
    return { status: "refused", refusedBy, reason: refusalText(outcome.revertReason, refusedBy), outcome };
  }
  return { status: "done", outcome, amountOut: action.fn === "swap" ? swappedAmountOut(outcome, vault) : null };
}

/** The `amountOut` of the vault's `Swapped` event in a receipt. */
export function swappedAmountOut(outcome: EvmOutcome, vault: Address): bigint | null {
  for (const log of outcome.logs) {
    if (lower(log.address) !== lower(vault)) continue;
    try {
      const event = decodeEventLog({ abi: AGENT_VAULT_ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
      if (event.eventName === "Swapped") return (event.args as { amountOut: bigint }).amountOut;
    } catch {
      // another event
    }
  }
  return null;
}
