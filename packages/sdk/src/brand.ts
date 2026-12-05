/**
 * Product name. `name` was decided on December 4 and is also the `name` of the
 * contracts' EIP-712 domains, deployed on Hedera testnet: it stays `sealcell`
 * (the protocol name, the CLI and its config folder). `displayName`, the name
 * shown on screen, is Sealy since December 5 (JB). The npm package is not
 * published yet. Change them only here (and in the package names).
 */
export const BRAND = {
  /** CLI name, config folder name, slash command name. */
  name: "sealcell",
  /** Name shown on screen. */
  displayName: "Sealy",
} as const;

/** Hedera testnet only (EVM chain id 296). */
export const HEDERA_TESTNET_CHAIN_ID = 296;
