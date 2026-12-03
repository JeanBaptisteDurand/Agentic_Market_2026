/**
 * Public constants of Hedera testnet used by every lane.
 *
 * The deployments file (`deployments/hedera-testnet.json`) stays the source of truth
 * for our own contracts and topics. `HEDERA_TESTNET_EXTERNAL` is the `external` block
 * that the deploy scripts copy into it (COMMON.md, the lead's fixed format).
 */
import { HEDERA_TESTNET_CHAIN_ID } from "./brand.ts";

export const HEDERA_TESTNET = {
  network: "hedera-testnet",
  chainId: HEDERA_TESTNET_CHAIN_ID,
  /** Public mirror node (REST), no key; CORS open. */
  mirrorNodeUrl: "https://testnet.mirrornode.hedera.com",
  /** Public JSON-RPC relay: free, rate-limited, development use only. */
  hashioUrl: "https://testnet.hashio.io/api",
  /** Keyless last-resort JSON-RPC relay. */
  thirdwebUrl: "https://296.rpc.thirdweb.com",
  hashscanUrl: "https://hashscan.io/testnet",
} as const;

export const HEDERA_TESTNET_EXTERNAL = {
  usdc: { tokenId: "0.0.429274", address: "0x0000000000000000000000000000000000068cda", decimals: 6 },
  saucerUsdc: { tokenId: "0.0.5449", address: "0x0000000000000000000000000000000000001549", decimals: 6 },
  erc8004: {
    identity: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
    reputation: "0x8004B663056A597Dffe9eCcC1965A193B7388713",
    validation: "0x8004Cb1BF31DAf7788923b405b754f57acEB4272",
  },
  saucerswap: {
    swapRouterV2: { contractId: "0.0.1414040", address: "0x0000000000000000000000000000000000159398" },
    quoterV2: { contractId: "0.0.1390002", address: "0x00000000000000000000000000000000001535b2" },
    routerV1: { contractId: "0.0.19264", address: "0x0000000000000000000000000000000000004b40" },
  },
  oracles: {
    chainlinkHbarUsd: "0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a",
    supraPush: "0x6Cd59830AAD978446e6cc7f6cc173aF7656Fb917",
  },
  daimoP256Verifier: "0xc2b78104907F722DABAc4C69f826a522B2754De4",
} as const;

/** WHBAR token used in SaucerSwap paths (spec S6 § 2; the WHBAR contract is 0.0.15057). */
export const WHBAR_TOKEN_ID = "0.0.15058";

/** `agentRegistry` value of an ERC-8004 registration on Hedera testnet (CAIP-10 style). */
export const ERC8004_AGENT_REGISTRY_TESTNET = `eip155:${HEDERA_TESTNET_CHAIN_ID}:${HEDERA_TESTNET_EXTERNAL.erc8004.identity}`;

/** I11: the caps of the `init` wallet, in Circle USDC base units. */
export const INIT_WALLET_CAPS = {
  /** 0.20 USDC per call; buying a credit pack counts as one call. */
  perCall: 200_000n,
  /** 1 USDC per UTC day. */
  daily: 1_000_000n,
} as const;

/** An agent with less HBAR than this is in Error (spec S6 § 1, spec S7 § 5): 5 HBAR in tinybars. */
export const LOW_HBAR_TINYBARS = 500_000_000n;

/** HCS: one message chunk carries at most 1024 bytes. */
export const HCS_MAX_MESSAGE_BYTES = 1024;

/** Agent templates of spec S6 § 2 (ids are ours; the display names are shown in the panel). */
export const AGENT_TEMPLATES = [
  { id: "smart-dca", name: "Smart DCA" },
  { id: "smart-dca-plus", name: "Smart DCA+" },
  { id: "sentinel", name: "Sentinel" },
  { id: "data-seller", name: "Hedera DeFi snapshot" },
  { id: "threshold-order", name: "Threshold order" },
  { id: "green-light", name: "Green light" },
] as const;

/** AI models sold by our gateway (spec S2 § 2): model id → display name. */
export const AI_MODELS = {
  "deepseek/deepseek-v4.1-flash-1017": "DeepSeek V4.1 Flash",
  "z-ai/glm-5.3": "GLM-5.3",
  "z-ai/glm-5.3-flash": "GLM-5.3 Flash",
} as const;

/** The display name of an AI model id; the id itself when it is unknown. */
export function aiModelLabel(modelId: string): string {
  return (AI_MODELS as Record<string, string>)[modelId] ?? modelId;
}

/** The display name of an agent template id; the id itself when it is unknown. */
export function templateLabel(templateId: string): string {
  return AGENT_TEMPLATES.find((t) => t.id === templateId)?.name ?? templateId;
}
