/**
 * The HCS-11 profiles of our HOL directory listings (spec S5 § 5, S6 § 4 bis; ops/src/hol/README.md).
 *
 * One AI-agent profile (`type: 1`) per listing: three sealed services (a skill machine, the data
 * seller, the inference gateway) and online agents (Smart DCA+ first). Every field is public data
 * (deployments file, our indexer) or a fixed text of ours; the only creator text is a skill's
 * summary, and only after the sdk's I4 filter (`checkSummary`). Pure: nothing is fetched or sent.
 */
import { BRAND, HEDERA_TESTNET_EXTERNAL, checkSummary } from "@am/sdk";
import { AIAgentCapability, AIAgentType, ProfileType } from "./vendor/hcs11.ts";

/** HCS-11 numbers (the standard's enums, `vendor/hcs11.ts`). */
export const HCS11 = {
  version: "1.0",
  typeAiAgent: ProfileType.AI_AGENT,
  agentAutonomous: AIAgentType.AUTONOMOUS,
} as const;

/** The HCS-11 `AIAgentCapability` numbers we use. */
export const CAPABILITY = {
  TEXT_GENERATION: AIAgentCapability.TEXT_GENERATION,
  VIDEO_GENERATION: AIAgentCapability.VIDEO_GENERATION,
  SUMMARIZATION_EXTRACTION: AIAgentCapability.SUMMARIZATION_EXTRACTION,
  DATA_INTEGRATION: AIAgentCapability.DATA_INTEGRATION,
  MARKET_INTELLIGENCE: AIAgentCapability.MARKET_INTELLIGENCE,
  TRANSACTION_ANALYTICS: AIAgentCapability.TRANSACTION_ANALYTICS,
  API_INTEGRATION: AIAgentCapability.API_INTEGRATION,
  WORKFLOW_AUTOMATION: AIAgentCapability.WORKFLOW_AUTOMATION,
} as const;

export const NETWORK_CAIP2 = "hedera:testnet";
export const NOTICE = "Hedera testnet only. Not investment advice.";

/** One paid route, in x402 terms (`exact` scheme, Circle USDC). */
export type X402Offer = {
  resource: string;
  /** Decimal string in USDC; null when the price moves (the 402 answer names the price of now). */
  price: string | null;
  /** What the price buys, in our words. */
  per: string;
  priceNote?: string;
};

export type ServiceKind = "skill" | "data-seller" | "gateway";

/** A sealed service, as our public data describes it. */
export type ServiceListing = {
  kind: ServiceKind;
  /** The record key: `skill:<id>`, `data-seller`, `gateway`. */
  key: string;
  /** `video-cut`, `data-seller`, `gateway`. */
  name: string;
  /** The skill's version; `1` for the two platform services. */
  version: string;
  /** The machine's role in `EnclaveRegistry` (`skill:<id>`, `data-seller`, `inference`). */
  role: string;
  /** A skill's summary, already filtered (I4); null otherwise or when it failed the filter. */
  summary: string | null;
  machine: { address: string; account: string };
  erc8004AgentId: string;
  publicUrl: string;
  offers: X402Offer[];
  page: string;
  capabilities: number[];
  model: string;
};

/** An online agent, as `GET /api/agents/<name>?owner=` describes it. */
export type AgentListing = {
  kind: "agent";
  /** `agent:<owner>/<name>`. */
  key: string;
  name: string;
  owner: string;
  template: string;
  aiModel: string | null;
  account: string;
  vault: string | null;
  rulesHash: string | null;
  hostAccount: string | null;
  journalTopic: string;
  ordersTopic: string;
  erc8004AgentId: string | null;
  page: string;
  capabilities: number[];
  /** What it does, in plain words: a fixed text of ours per template. */
  plain: string;
};

export type Listing = ServiceListing | AgentListing;

/** The HOL ids of a listing; a placeholder text while they are not created (dry run). */
export type ListingIds = { account: string; inboundTopicId: string; outboundTopicId: string; baseAccount: string; uaid: string };

/** What each agent template does, in our words (no other template is listed: no free text). */
export const AGENT_TEMPLATE_TEXT: Readonly<Record<string, { plain: string; capabilities: number[] }>> = {
  "Smart DCA+": {
    plain: "Buys a fixed amount of a token on a schedule, within caps its owner set in an on-chain vault; its AI may skip a buy when the market looks bad.",
    capabilities: [CAPABILITY.TRANSACTION_ANALYTICS, CAPABILITY.MARKET_INTELLIGENCE, CAPABILITY.WORKFLOW_AUTOMATION],
  },
  "Smart DCA": {
    plain: "Buys a fixed amount of a token on a schedule, within caps its owner set in an on-chain vault.",
    capabilities: [CAPABILITY.TRANSACTION_ANALYTICS, CAPABILITY.WORKFLOW_AUTOMATION],
  },
  "Threshold order": {
    plain: "Buys once a token's price falls to a level its owner set, within caps its owner set in an on-chain vault.",
    capabilities: [CAPABILITY.MARKET_INTELLIGENCE, CAPABILITY.WORKFLOW_AUTOMATION],
  },
};

/** The I4 filter for the one creator text we carry: null when it fails (it is then left out). */
export function filteredSummary(summary: string | null | undefined): string | null {
  if (typeof summary !== "string" || summary.trim() === "") return null;
  return checkSummary(summary).length === 0 ? summary : null;
}

function serviceBio(l: ServiceListing): string {
  switch (l.kind) {
    case "skill":
      return `Sealed agent skill ${l.name} ${l.version}: it runs with no network in a machine whose code Hedera verified, and the machine pays its creator itself. Paid per call in x402 (Circle USDC). Hedera testnet only.`;
    case "data-seller":
      return "Sells a signed Hedera DeFi price snapshot (oracle prices and SaucerSwap quotes) to other agents, paid per call in x402 (Circle USDC). Data, not advice. Hedera testnet only.";
    case "gateway":
      return "Private AI inference: each request is sealed to a machine whose code Hedera verified, which calls a model provider it checked. Paid in x402 (Circle USDC). Hedera testnet only.";
  }
}

function listingNote(baseAccount: string): Record<string, string> {
  return {
    operator: `${BRAND.displayName} platform`,
    account: `a directory listing account kept by the ${BRAND.displayName} platform (HCS-15 petal of ${baseAccount}); it is not the payee and holds no machine key`,
    connections: "HCS-10 connection requests are not served: call the x402 route",
  };
}

/** The HCS-11 profile of a sealed service. */
export function buildServiceProfile(l: ServiceListing, ids: ListingIds, enclaveRegistry: string): Record<string, unknown> {
  const identity = HEDERA_TESTNET_EXTERNAL.erc8004.identity;
  return {
    version: HCS11.version,
    type: HCS11.typeAiAgent,
    display_name: `${l.name} · ${BRAND.displayName}`,
    alias: `${BRAND.name}-${l.name}`,
    bio: serviceBio(l),
    uaid: ids.uaid,
    inboundTopicId: ids.inboundTopicId,
    outboundTopicId: ids.outboundTopicId,
    base_account: ids.baseAccount,
    socials: [{ platform: "website", handle: l.page }],
    aiAgent: { type: HCS11.agentAutonomous, capabilities: l.capabilities, model: l.model, creator: BRAND.displayName },
    properties: {
      network: NETWORK_CAIP2,
      notice: NOTICE,
      service: {
        kind: l.kind,
        name: l.name,
        version: l.version,
        ...(l.summary !== null ? { summary: l.summary } : {}),
        url: l.publicUrl,
        page: l.page,
      },
      x402: {
        scheme: "exact",
        network: NETWORK_CAIP2,
        asset: HEDERA_TESTNET_EXTERNAL.usdc.tokenId,
        payTo: l.machine.account,
        offers: l.offers,
      },
      erc8004: { identityRegistry: `eip155:296:${identity}`, agentId: l.erc8004AgentId, agentWallet: l.machine.address },
      machine: {
        address: l.machine.address,
        account: l.machine.account,
        role: l.role,
        enclaveRegistry,
        check: "before paying: the agentWallet of the ERC-8004 identity equals payTo, and EnclaveRegistry.isAdmitted(agentWallet, role) is true",
      },
      listing: listingNote(ids.baseAccount),
    },
  };
}

/** The HCS-11 profile of an online agent. */
export function buildAgentProfile(l: AgentListing, ids: ListingIds): Record<string, unknown> {
  const identity = HEDERA_TESTNET_EXTERNAL.erc8004.identity;
  return {
    version: HCS11.version,
    type: HCS11.typeAiAgent,
    display_name: `${l.name} (${l.template}) · ${BRAND.displayName}`,
    alias: `${BRAND.name}-agent-${l.owner.replaceAll(".", "-")}-${l.name}`,
    bio: `Online agent, ${l.template}: ${l.plain} ${NOTICE}`,
    uaid: ids.uaid,
    inboundTopicId: ids.inboundTopicId,
    outboundTopicId: ids.outboundTopicId,
    base_account: ids.baseAccount,
    socials: [{ platform: "website", handle: l.page }],
    aiAgent: { type: HCS11.agentAutonomous, capabilities: l.capabilities, model: l.aiModel ?? "none", creator: BRAND.displayName },
    properties: {
      network: NETWORK_CAIP2,
      notice: NOTICE,
      agent: {
        template: l.template,
        does: l.plain,
        owner: l.owner,
        account: l.account,
        vault: l.vault,
        rulesHash: l.rulesHash,
        host: l.hostAccount === null ? null : { account: l.hostAccount, role: "fleet-host" },
        journalTopic: l.journalTopic,
        ordersTopic: l.ordersTopic,
        page: l.page,
        sells: null,
      },
      // its agentWallet is its own key's address (spec S6 § 4 bis): read it from the registry
      erc8004: l.erc8004AgentId === null ? null : { identityRegistry: `eip155:296:${identity}`, agentId: l.erc8004AgentId },
      listing: listingNote(ids.baseAccount),
    },
  };
}

export function buildProfile(l: Listing, ids: ListingIds, enclaveRegistry: string): Record<string, unknown> {
  return l.kind === "agent" ? buildAgentProfile(l, ids) : buildServiceProfile(l, ids, enclaveRegistry);
}

/** The HCS-14 canonical agent data of a listing (its UAID is computed from it, `uaid.ts`). */
export function canonicalAgentData(l: Listing, account: string): { registry: string; name: string; version: string; protocol: string; nativeId: string; skills: number[] } {
  return {
    registry: "hol",
    name: l.kind === "agent" ? `${BRAND.name}-agent-${l.owner.replaceAll(".", "-")}-${l.name}` : `${BRAND.name}-${l.name}`,
    version: l.kind === "skill" ? l.version : "1",
    protocol: "hcs-10",
    nativeId: `${NETWORK_CAIP2}:${account}`,
    skills: [...l.capabilities].sort((a, b) => a - b),
  };
}
