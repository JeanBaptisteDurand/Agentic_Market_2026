/**
 * What a recipe is (spec S6 § 1): the rules the owner sets (a params schema with bounds), a
 * decision function (pure: no I/O, no clock, no randomness), and the vault functions it may
 * call. The host reads the inputs, calls `decide`, and executes only the actions whose vault
 * function is in `allowedVaultFunctions` (src/host/executor.ts refuses anything else).
 */
import type { Hex } from "viem";
import type { z } from "zod";
import type { Address } from "../src/chain/evm.ts";
import type { Venue } from "../src/chain/saucerswap.ts";

/**
 * The `AgentVault` functions an agent key can call (contracts/src/AgentVault.sol). A swap above
 * the token's soft limit is sent as `requestLargeSwap` under the same "swap" permission (the
 * executor does it), never as `requestLarge`, which the vault refuses for a swap.
 */
export const VAULT_FUNCTIONS = ["swap", "topUp", "pay", "pause", "requestLarge"] as const;
export type VaultFunction = (typeof VAULT_FUNCTIONS)[number];

/** Journal `data`: short tokens without spaces, booleans or null (sdk `JournalDataSchema`). */
export type JournalData = Record<string, string | boolean | null>;

export type SwapAction = {
  fn: "swap";
  venue: Venue;
  tokenIn: Address;
  tokenOut: Address;
  amountIn: bigint;
  /** The quote this decision used. */
  expectedOut: bigint;
  /** The slippage bound given to the vault: never 0. */
  minOut: bigint;
  path: Hex;
};

export type SentinelCause = "oracle-gap" | "stale-price" | "fast-spend" | "low-hbar";

export type PauseAction = {
  fn: "pause";
  /** The vault to pause (as its guardian). */
  vault: Address;
  /** The watched agent's account, for the journal (`target`); null if unknown. */
  target: string | null;
  cause: SentinelCause;
};

export type TopUpAction = { fn: "topUp"; amount: bigint };

export type RecipeAction = SwapAction | PauseAction | TopUpAction;

/** One turn's decision, before the host writes it to `journal-<agent>`. */
export type Decision = {
  /** The `decision` message's verb: `buy`, `skip`, `wait`, `pause`, `watch`, `stop`. */
  verb: string;
  /** Our words: the host filters it again (200 characters, no link, code or instruction words). */
  reason: string;
  data: JournalData;
  actions: RecipeAction[];
  amount: bigint | null;
  /** `0.0.x` of the token the decision spends, or null. */
  tokenId: string | null;
  venue: Venue | null;
};

/** The static description of a recipe; its `decide` functions live in its own file. */
export type RecipeInfo<P = unknown> = {
  id: string;
  /** Display name (`templateLabel(id)` in the sdk). */
  name: string;
  /** True when a turn buys an AI decision (x402, from the gateway). */
  usesAi: boolean;
  /** The vault functions this recipe may call; anything else is refused by the host. */
  allowedVaultFunctions: readonly VaultFunction[];
  /** The owner's bounds; `parse({})` gives the defaults. */
  paramsSchema: z.ZodType<P>;
  /** Seconds between turns by default. */
  defaultTurnSeconds: number;
  /**
   * When set, the agent looks this often (at most) and writes a heartbeat only every announced
   * `turnSeconds` (the panel's "2 turns" rule), plus a line whenever something changes.
   */
  checkSeconds?: number;
};

/** True when `fn` is one of the recipe's allowed vault functions. */
export function isAllowedVaultFunction(recipe: Pick<RecipeInfo, "allowedVaultFunctions">, fn: string): fn is VaultFunction {
  return (recipe.allowedVaultFunctions as readonly string[]).includes(fn);
}

/** Basis points as a short percent for reasons: `310` → `3.1%`. */
export function percent(bps: number): string {
  return `${(bps / 100).toFixed(1)}%`;
}
