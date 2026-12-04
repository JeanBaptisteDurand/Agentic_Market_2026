/**
 * Building and hashing the vault rules.
 *
 * `policyOf()` = keccak256 of the exact UTF-8 bytes of the rules JSON text that the owner
 * publishes in `set-rules` and gives to the vault at creation (contracts/README.md, "Vault
 * rules hash"). We always write that text as the canonical JSON of the rules
 * (`canonicalRulesJson`), so `rulesHash(rules)` and `rulesHashOfText(text)` agree, and anyone
 * can recompute the hash from the published text (docs/contracts/hcs-messages.md).
 */
import { encodeAbiParameters, keccak256, type Hex } from "viem";
import { canonicalJson } from "./canonicalJson.ts";
import { NO_ADDRESS, VaultRulesSchema, type SwapRoute, type SwapVenue, type VaultRules } from "./contracts/vaultRules.ts";
import { isEntityId, toLongZeroAddress } from "./ids.ts";

type Amount = bigint | number;

export type VaultRulesInput = {
  /** The agent template id (`smart-dca-plus`). */
  template: string;
  /** Tokens by `0.0.x` id or EVM address, with caps in base units; the trading token first. */
  tokens: ReadonlyArray<{ token: string; dailyCap: Amount; maxPerOp: Amount; softLimit?: Amount }>;
  /** The `topUp` token (Circle USDC), by id or address. */
  topUpToken: string;
  topUpDailyCap: Amount;
  /** Allowed `pay` recipients (ids or addresses, any case, any order, duplicates allowed); never a router. */
  recipients: readonly string[];
  /** Default: none (the zero address). */
  routerV2?: string | null;
  routerV1?: string | null;
  /** End of the rules: unix seconds or a Date. */
  endsAt: number | Date;
  /** Default: none (the zero address). */
  guardian?: string | null;
  /**
   * The only swaps the agent may make (8 at most): the venue and the exact packed path
   * (`swapPathV2`, `swapPathV1`), `minRate` default 0. Default: none (the agent cannot swap).
   */
  swapRoutes?: ReadonlyArray<{ venue: SwapVenue; path: string; minRate?: bigint | number | string }>;
};

export class RulesError extends Error {
  override name = "RulesError";
}

const address = (value: string): string => {
  const isId: boolean = isEntityId(value);
  return isId ? toLongZeroAddress(value) : value.toLowerCase();
};

function amount(value: Amount, what: string): number {
  const n = typeof value === "bigint" ? Number(value) : value;
  if (!Number.isSafeInteger(n) || n < 0 || (typeof value === "bigint" && BigInt(n) !== value)) {
    throw new RulesError(`${what} must be a non-negative safe integer in base units`);
  }
  return n;
}

function minRate(value: bigint | number | string | undefined, what: string): number | string {
  let n: bigint;
  try {
    n = BigInt(value ?? 0);
  } catch {
    throw new RulesError(`${what} must be a non-negative integer`);
  }
  if (n < 0n || n >= 2n ** 256n || (typeof value === "number" && !Number.isSafeInteger(value))) {
    throw new RulesError(`${what} must be a non-negative integer under 2^256`);
  }
  return n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : n.toString();
}

/**
 * The packed SaucerSwap V2 path of `AgentVault.swap`: token, 3-byte fee, token, … (Uniswap V3
 * style). Tokens by `0.0.x` id or address; `fees[i]` is the pool between `tokens[i]` and
 * `tokens[i + 1]` in hundredths of a basis point (3000 = 0.3 %, `0x000bb8`).
 */
export function swapPathV2(tokens: readonly string[], fees: readonly number[]): Hex {
  if (tokens.length < 2 || fees.length !== tokens.length - 1) throw new RulesError("a V2 path is token, fee, token, …");
  let out = address(tokens[0]!).slice(2);
  fees.forEach((fee, i) => {
    if (!Number.isInteger(fee) || fee < 0 || fee >= 2 ** 24) throw new RulesError(`bad fee tier: ${fee}`);
    out += fee.toString(16).padStart(6, "0") + address(tokens[i + 1]!).slice(2);
  });
  return `0x${out}`;
}

/** The packed SaucerSwap V1 path of `AgentVault.swap`: 20-byte token addresses, two at least. */
export function swapPathV1(tokens: readonly string[]): Hex {
  if (tokens.length < 2) throw new RulesError("a V1 path has at least two tokens");
  return `0x${tokens.map((t) => address(t).slice(2)).join("")}`;
}

/** The key the vault gives a route (`AgentVault.routeKey(venue, path)` = keccak256(abi.encode(venue, path))). */
export function swapRouteKey(route: Pick<SwapRoute, "venue" | "path">): Hex {
  return keccak256(encodeAbiParameters([{ type: "uint8" }, { type: "bytes" }], [route.venue === "V2" ? 0 : 1, route.path as Hex]));
}

/** `minRate` of a route as a bigint (absent = 0). */
export function swapRouteMinRate(route: Pick<SwapRoute, "minRate">): bigint {
  return BigInt(route.minRate ?? 0);
}

/**
 * Normalizes the input and validates it: lowercase addresses (`0.0.x` ids become long-zero
 * addresses), recipients sorted and unique, amounts as JSON integers, absent routers and
 * guardian as the zero address, swap routes sorted (V2 first, then by path) with `minRate`
 * always written.
 *
 * Long-zero addresses (B3, docs/rehearsal.md): `routerV1`/`routerV2`, recipients and tokens given
 * as `0.0.x` become `0x` + the entity number in hex. The vault calls the HTS `approve(router)` with
 * that address, and HTS accepts it only if it is the contract's canonical EVM address. That holds
 * for HTS tokens and for contracts created with Hedera's `ContractCreate` (SaucerSwap's routers and
 * quoter, VERIFIED on the testnet mirror node, 4/12), not for a contract created by an EVM `CREATE`
 * through a JSON-RPC relay (our vaults, factory, registries, any new router): HTS answers
 * `INVALID_ALLOWANCE_SPENDER_ID`. For such a router or recipient, pass its `evm_address` from the
 * mirror node (`/api/v1/contracts/<id>`), never its `0.0.x`.
 */
export function buildVaultRules(input: VaultRulesInput): VaultRules {
  return VaultRulesSchema.parse({
    version: 1,
    template: input.template,
    tokens: input.tokens.map((t, i) => ({
      token: address(t.token),
      dailyCap: amount(t.dailyCap, `tokens[${i}].dailyCap`),
      maxPerOp: amount(t.maxPerOp, `tokens[${i}].maxPerOp`),
      ...(t.softLimit !== undefined ? { softLimit: amount(t.softLimit, `tokens[${i}].softLimit`) } : {}),
    })),
    topUpToken: address(input.topUpToken),
    topUpDailyCap: amount(input.topUpDailyCap, "topUpDailyCap"),
    recipients: [...new Set(input.recipients.map(address))].sort(),
    routerV2: input.routerV2 ? address(input.routerV2) : NO_ADDRESS,
    routerV1: input.routerV1 ? address(input.routerV1) : NO_ADDRESS,
    endsAt: input.endsAt instanceof Date ? Math.floor(input.endsAt.getTime() / 1000) : input.endsAt,
    guardian: input.guardian ? address(input.guardian) : NO_ADDRESS,
    swapRoutes: (input.swapRoutes ?? [])
      .map((r, i) => ({ venue: r.venue, path: r.path.toLowerCase(), minRate: minRate(r.minRate, `swapRoutes[${i}].minRate`) }))
      .sort((a, b) => (a.venue === b.venue ? (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) : a.venue === "V2" ? -1 : 1)),
  });
}

/** The text to publish in `set-rules` and to give to the vault: the canonical JSON of the rules. */
export function canonicalRulesJson(rules: VaultRules): string {
  return canonicalJson(VaultRulesSchema.parse(rules));
}

/** keccak256 of the exact UTF-8 bytes of a rules JSON text: what `policyOf()` returns. */
export function rulesHashOfText(rulesJson: string): Hex {
  return keccak256(new TextEncoder().encode(rulesJson));
}

/** The hash of rules written as their canonical text (`rulesHashOfText(canonicalRulesJson(rules))`). */
export function rulesHash(rules: VaultRules): Hex {
  return rulesHashOfText(canonicalRulesJson(rules));
}

/** Reads a rules JSON text (shape only; its hash is `rulesHashOfText(text)`). */
export function parseRulesJson(rulesJson: string): VaultRules {
  let json: unknown;
  try {
    json = JSON.parse(rulesJson);
  } catch {
    throw new RulesError("the rules are not JSON");
  }
  return VaultRulesSchema.parse(json);
}

/** True when a hash read on chain (`policyOf()`) or in `set-rules` is the hash of this exact text. */
export function rulesTextMatchesHash(rulesJson: string, hash: string): boolean {
  return rulesHashOfText(rulesJson) === hash.toLowerCase();
}
