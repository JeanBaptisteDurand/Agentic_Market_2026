/**
 * Building and hashing the vault rules.
 *
 * `rulesHash(rules)` = keccak256(UTF-8 bytes of the canonical JSON of the rules). The vault
 * stores this value and returns it from `policyOf()`; anyone can read the `set-rules`
 * order on `orders-<agent>`, recompute the hash and compare (ARCHITECTURE § 5.9).
 */
import type { Hex } from "viem";
import { toBaseUnits } from "./amounts.ts";
import { canonicalJson, keccak256CanonicalJson } from "./canonicalJson.ts";
import { VaultRulesSchema, type VaultRules } from "./contracts/vaultRules.ts";

type Amount = bigint | string;

export type VaultRulesInput = {
  /** Caps per token id, in base units. */
  tokens: Record<string, { dailyCap: Amount; maxPerOp: Amount }>;
  /** Sub-cap of `topUp` per 24 h, in Circle USDC base units. */
  topUpDailyCap: Amount;
  /** Allowed recipients, any case, any order, duplicates allowed. */
  recipients: readonly string[];
  guardian?: string | null;
  /** End of the rules: unix seconds or a Date. */
  endsAt: number | Date;
  approval?: { softThreshold: Record<string, Amount>; windowSeconds: number };
};

const toUnits = (value: Amount): string => (typeof value === "bigint" ? toBaseUnits(value) : value);

/** Normalizes the input (lowercase addresses, sorted unique recipients, base-unit strings) and validates it. */
export function buildVaultRules(input: VaultRulesInput): VaultRules {
  const tokens: Record<string, { dailyCap: string; maxPerOp: string }> = {};
  for (const [tokenId, caps] of Object.entries(input.tokens)) {
    tokens[tokenId] = { dailyCap: toUnits(caps.dailyCap), maxPerOp: toUnits(caps.maxPerOp) };
  }
  const recipients = [...new Set(input.recipients.map((r) => r.toLowerCase()))].sort();
  const endsAt = input.endsAt instanceof Date ? Math.floor(input.endsAt.getTime() / 1000) : input.endsAt;
  const rules: Record<string, unknown> = {
    version: 1,
    tokens,
    topUpDailyCap: toUnits(input.topUpDailyCap),
    recipients,
    guardian: input.guardian ? input.guardian.toLowerCase() : null,
    endsAt,
  };
  if (input.approval) {
    const softThreshold: Record<string, string> = {};
    for (const [tokenId, amount] of Object.entries(input.approval.softThreshold)) softThreshold[tokenId] = toUnits(amount);
    rules["approval"] = { softThreshold, windowSeconds: input.approval.windowSeconds };
  }
  return VaultRulesSchema.parse(rules);
}

/** The exact text that is hashed: the canonical JSON of the validated rules. */
export function canonicalRulesJson(rules: VaultRules): string {
  return canonicalJson(VaultRulesSchema.parse(rules));
}

/** keccak256 of the canonical rules JSON (UTF-8): the value of `policyOf()`. */
export function rulesHash(rules: VaultRules): Hex {
  return keccak256CanonicalJson(VaultRulesSchema.parse(rules));
}

/** True when the hash read on chain (`policyOf()`) or published in `set-rules` matches the rules. */
export function rulesMatchHash(rules: VaultRules, hash: string): boolean {
  return rulesHash(rules) === hash.toLowerCase();
}
