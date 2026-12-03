/**
 * `deployments/hedera-testnet.json` (written by the deploy scripts of lane A, read by
 * everyone) and `deployments/vault-<owner 0.0.x>.json` (one per owner, written by lane C).
 * The format is fixed by the lead (COMMON.md); see docs/contracts/deployments.md.
 */
import { z } from "zod";
import { HEDERA_TESTNET_CHAIN_ID } from "../brand.ts";
import { AddressSchema, Bytes32Schema, EntityIdSchema, IsoDateTimeSchema } from "./primitives.ts";

/**
 * One deployed contract: its EVM address, its `0.0.x` id and the hash of its deploy transaction.
 * `contractId` is `""` while the mirror node does not know it yet (the recorder's offline mode).
 */
export const ContractDeploymentSchema = z.object({
  address: AddressSchema,
  contractId: z.union([EntityIdSchema, z.literal("")]),
  /** The EVM hash of the deploy transaction (`0x` + 64 hex digits), as the JSON-RPC relay returns it. */
  deployTx: z.string().regex(/^0x[0-9a-fA-F]{64}$/, "expected a 32-byte transaction hash (0x + 64 hex digits)"),
});
export type ContractDeployment = z.infer<typeof ContractDeploymentSchema>;

const TokenSchema = z.object({
  tokenId: EntityIdSchema,
  address: AddressSchema,
  decimals: z.number().int().min(0).max(18),
});

const SaucerswapContractSchema = z.object({
  contractId: EntityIdSchema,
  address: AddressSchema,
});

/** The names of our own contracts in the file. Other entries are allowed (for example a vault factory). */
export const OUR_CONTRACTS = ["EnclaveRegistry", "SkillRegistry", "ReceiptVotes"] as const;
export type OurContractName = (typeof OUR_CONTRACTS)[number];

export const DeploymentsSchema = z.object({
  network: z.literal("hedera-testnet"),
  chainId: z.literal(HEDERA_TESTNET_CHAIN_ID),
  updatedAt: IsoDateTimeSchema,
  /**
   * Our contracts. Each named entry is optional so that a partly deployed file still
   * parses; read one with `requireContract`, which fails with a clear message.
   */
  contracts: z
    .object({
      EnclaveRegistry: ContractDeploymentSchema.optional(),
      SkillRegistry: ContractDeploymentSchema.optional(),
      ReceiptVotes: ContractDeploymentSchema.optional(),
    })
    .catchall(ContractDeploymentSchema),
  external: z.object({
    usdc: TokenSchema,
    saucerUsdc: TokenSchema,
    erc8004: z.object({
      identity: AddressSchema,
      reputation: AddressSchema,
      validation: AddressSchema,
    }),
    saucerswap: z.object({
      swapRouterV2: SaucerswapContractSchema,
      quoterV2: SaucerswapContractSchema,
      routerV1: SaucerswapContractSchema,
    }),
    oracles: z.object({
      chainlinkHbarUsd: AddressSchema,
      supraPush: AddressSchema,
    }),
    daimoP256Verifier: AddressSchema,
  }),
  /**
   * Our HCS topics. Absent or `""` until created (contracts/script/record-deployment.mjs writes `""`);
   * read one with `requireTopic`.
   */
  topics: z.object({
    machines: z.union([EntityIdSchema, z.literal("")]).optional(),
    skills: z.union([EntityIdSchema, z.literal("")]).optional(),
    verify: z.union([EntityIdSchema, z.literal("")]).optional(),
  }),
});
export type Deployments = z.infer<typeof DeploymentsSchema>;

/** `deployments/vault-<owner 0.0.x>.json`: the vault of one owner and the hash of its rules. */
export const VaultDeploymentSchema = z.object({
  owner: EntityIdSchema,
  vault: ContractDeploymentSchema,
  /** keccak256 of the canonical rules JSON; equals the vault's `policyOf()` (docs/contracts/hcs-messages.md). */
  rulesHash: Bytes32Schema,
  updatedAt: IsoDateTimeSchema,
});
export type VaultDeployment = z.infer<typeof VaultDeploymentSchema>;

export class MissingDeploymentError extends Error {
  override name = "MissingDeploymentError";
}

/** A contract of the deployments file, or a clear error if it is not deployed yet. */
export function requireContract(deployments: Deployments, name: OurContractName | (string & {})): ContractDeployment {
  const entry = deployments.contracts[name];
  if (!entry) throw new MissingDeploymentError(`${name} is not in deployments/hedera-testnet.json yet`);
  return entry;
}

/** A topic of the deployments file, or a clear error if it is not created yet (absent or `""`). */
export function requireTopic(deployments: Deployments, name: keyof Deployments["topics"]): string {
  const topic = deployments.topics[name];
  if (!topic) throw new MissingDeploymentError(`the ${name} topic is not in deployments/hedera-testnet.json yet`);
  return topic;
}

/** The `0.0.x` id of a deployed contract, or a clear error while it is still `""`. */
export function requireContractId(deployments: Deployments, name: OurContractName | (string & {})): string {
  const { contractId } = requireContract(deployments, name);
  if (!contractId) throw new MissingDeploymentError(`${name} has no 0.0.x id yet (the mirror node did not know it when recorded)`);
  return contractId;
}
