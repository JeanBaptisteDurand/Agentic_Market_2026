/**
 * Building and hashing the vault rules.
 *
 * `policyOf()` = keccak256 of the exact UTF-8 bytes of the rules JSON text that the owner
 * publishes in `set-rules` and gives to the vault at creation (contracts/README.md, "Vault
 * rules hash"). We always write that text as the canonical JSON of the rules
 * (`canonicalRulesJson`), so `rulesHash(rules)` and `rulesHashOfText(text)` agree, and anyone
 * can recompute the hash from the published text (docs/contracts/hcs-messages.md).
 */
import { keccak256, type Hex } from "viem";
import { canonicalJson } from "./canonicalJson.ts";
import { NO_ADDRESS, VaultRulesSchema, type VaultRules } from "./contracts/vaultRules.ts";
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
  /** Allowed recipients (ids or addresses, any case, any order, duplicates allowed). */
  recipients: readonly string[];
  /** Default: none (the zero address). */
  routerV2?: string | null;
  routerV1?: string | null;
  /** End of the rules: unix seconds or a Date. */
  endsAt: number | Date;
  /** Default: none (the zero address). */
  guardian?: string | null;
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

/**
 * Normalizes the input and validates it: lowercase addresses (`0.0.x` ids become long-zero
 * addresses), recipients sorted and unique, amounts as JSON integers, absent routers and
 * guardian as the zero address.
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
