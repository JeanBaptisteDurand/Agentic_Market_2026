/**
 * The ERC-8004 identity of an online agent (spec S6 § 4 bis, ARCHITECTURE § 5.8): the agent key
 * calls `register(agentURI)` itself, so it owns the identity and its `agentWallet` is its own
 * address. The card points to its birth certificate (the `born` message of its journal), its vault,
 * its topics and its host. A night agent is not an admitted machine, so it does not claim the
 * "tee-attestation" verdict: its card points to its host instead (OPINION, spec S6 § 4 bis).
 */
import {
  BRAND,
  bytesToBase64,
  canonicalJson,
  Erc8004RegistrationSchema,
  ERC8004_REGISTRATION_TYPE,
  hashscanContractUrl,
  hashscanTopicUrl,
  HEDERA_TESTNET_CHAIN_ID,
  templateLabel,
  type Erc8004Registration,
} from "@am/sdk";
import { decodeEventLog, encodeFunctionData, type Hex } from "viem";
import { ERC8004_IDENTITY_ABI } from "../abi.ts";
import { lower, type Address } from "../chain/evm.ts";
import type { EvmLog } from "../kit.ts";

export type AgentCardInput = {
  name: string;
  templateId: string;
  journalTopic: string;
  ledgerTopic: string;
  ordersTopic: string;
  /** The vault's `0.0.x` id when known, else its address; null for the Sentinel. */
  vault: { id: string | null; address: Address } | null;
  hostAddress: Address;
  /** The agent's page on our site, if there is one. */
  pageUrl?: string | null;
};

export function buildAgentCard(input: AgentCardInput): Erc8004Registration {
  const services: Erc8004Registration["services"] = [
    { name: "journal", endpoint: hashscanTopicUrl(input.journalTopic) },
    { name: "birth-certificate", endpoint: hashscanTopicUrl(input.journalTopic), version: "journal message 1 (born)" },
    { name: "orders", endpoint: hashscanTopicUrl(input.ordersTopic) },
    { name: "ledger", endpoint: hashscanTopicUrl(input.ledgerTopic) },
    { name: "fleet-host", endpoint: `eip155:${HEDERA_TESTNET_CHAIN_ID}:${input.hostAddress}` },
  ];
  if (input.vault !== null) {
    services.push({
      name: "vault",
      endpoint: input.vault.id !== null ? hashscanContractUrl(input.vault.id) : `eip155:${HEDERA_TESTNET_CHAIN_ID}:${input.vault.address}`,
    });
  }
  if (input.pageUrl) services.push({ name: "web", endpoint: input.pageUrl });
  return Erc8004RegistrationSchema.parse({
    type: ERC8004_REGISTRATION_TYPE,
    name: `${BRAND.name} ${input.name}`,
    description:
      `An online agent of ${BRAND.displayName} (template ${templateLabel(input.templateId)}). It runs its owner's rules inside a verified ` +
      "machine; its vault caps every spend and the owner can stop it at any time. Hedera testnet. Not investment advice.",
    image: "",
    services,
    x402Support: false,
    active: true,
    registrations: [],
    supportedTrust: ["reputation"],
  });
}

/** The card as a `data:` URI (no server needed; the bytes are the canonical JSON). */
export function agentUri(card: Erc8004Registration): string {
  return `data:application/json;base64,${bytesToBase64(new TextEncoder().encode(canonicalJson(card)))}`;
}

export function encodeRegister(uri: string): Hex {
  return encodeFunctionData({ abi: ERC8004_IDENTITY_ABI, functionName: "register", args: [uri] });
}

/** The new identity's id: the ERC-721 `Transfer` from 0 to the agent in the registration's logs. */
export function agentIdFromLogs(logs: readonly EvmLog[], registry: Address, agent: Address): bigint | null {
  for (const log of logs) {
    if (lower(log.address) !== lower(registry)) continue;
    try {
      const event = decodeEventLog({ abi: ERC8004_IDENTITY_ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
      if (event.eventName !== "Transfer") continue;
      const args = event.args as { from: string; to: string; tokenId: bigint };
      if (/^0x0{40}$/i.test(args.from) && lower(args.to) === lower(agent)) return args.tokenId;
    } catch {
      // another event
    }
  }
  return null;
}

/**
 * Gas for `register` with the card as a data URI: the registry stores the URI, about 20 000 gas per
 * 32 bytes. The local rehearsal measured 994 410 gas for an agent's card against a registry that
 * stores it the same way (docs/rehearsal.md): 1.2 M left 17 % of margin, and a longer card or the
 * real registry's extra writes would fail with INSUFFICIENT_GAS (the agent then has no identity).
 * Hedera charges the gas used, not the limit: 3 M costs nothing more.
 */
export const REGISTER_GAS = 3_000_000n;
