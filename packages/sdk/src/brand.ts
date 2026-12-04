/**
 * Product name, decided on December 4 (also the `name` of the contracts'
 * EIP-712 domains). The domain is not bought and the npm package is not
 * published yet. Change it only here (and in the package names).
 */
export const BRAND = {
  /** CLI name, config folder name, slash command name. */
  name: "sealcell",
  /** Name shown on screen. */
  displayName: "Sealcell",
} as const;

/** Hedera testnet only (EVM chain id 296). */
export const HEDERA_TESTNET_CHAIN_ID = 296;
