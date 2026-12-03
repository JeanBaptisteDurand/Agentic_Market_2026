/**
 * The ERC-8004 registration file of a machine or an agent (ARCHITECTURE § 5.8, spec S2 § 1,
 * spec S6 § 4 bis): the JSON its `agentURI` points to. Owned by the machine or agent key
 * itself, so its `agentWallet` (set to the owner at registration, EIP-8004) is its x402
 * `payTo` (I16).
 */
import { z } from "zod";
import { ERC8004_AGENT_REGISTRY_TESTNET } from "../constants.ts";

export const ERC8004_REGISTRATION_TYPE = "https://eips.ethereum.org/EIPS/eip-8004#registration-v1";

export const Erc8004ServiceSchema = z.object({
  /** `web`, `MCP`, `x402`, `A2A`… (EIP-8004 gives examples, not a closed list). */
  name: z.string().min(1).max(40),
  endpoint: z.string().min(1).max(500),
  version: z.string().max(40).optional(),
});

/** Strips unknown fields: other tools write these files too. */
export const Erc8004RegistrationSchema = z.object({
  type: z.literal(ERC8004_REGISTRATION_TYPE),
  name: z.string().min(1).max(80),
  description: z.string().max(1000),
  image: z.string().max(500),
  /** For a machine: its x402 address, our MCP, its machine page. For a night agent: its birth certificate, vault and topics too. */
  services: z.array(Erc8004ServiceSchema).max(16),
  x402Support: z.boolean(),
  active: z.boolean().optional(),
  registrations: z
    .array(
      z.object({
        /** `eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e` on Hedera testnet. */
        agentRegistry: z.string().regex(/^eip155:\d+:0x[0-9a-fA-F]{40}$/),
        agentId: z.union([z.number().int().min(0), z.string().regex(/^(0|[1-9]\d{0,77})$/)]),
      }),
    )
    .max(8),
  /** `["tee-attestation", "reputation"]` for our machines. */
  supportedTrust: z.array(z.string().min(1).max(40)).max(8).optional(),
});
export type Erc8004Registration = z.infer<typeof Erc8004RegistrationSchema>;

/** The `registrations` entry of an identity on Hedera testnet. */
export function testnetRegistration(agentId: bigint | number): { agentRegistry: string; agentId: string } {
  return { agentRegistry: ERC8004_AGENT_REGISTRY_TESTNET, agentId: BigInt(agentId).toString() };
}
