/**
 * The local network profile of the rehearsal process (phase 2: product code). Our code is pinned to
 * Hedera testnet in four kinds of places: the Hedera SDK client (`Client.forTestnet()`), viem's
 * `hederaTestnet` chain (id 296), the sdk's network constants (`HEDERA_TESTNET`,
 * `HEDERA_TESTNET_EXTERNAL`, `PUBLIC_RELAYS`) and the EIP-712 domains (`EIP712_DOMAIN`,
 * `ADMISSION_DOMAIN`, chain id 296). Each is an object read at call time, so this process points
 * it at the local network BEFORE importing any product module (some copy a value at load time:
 * `X402_ASSET`, `SPLIT_TOKEN_ID`, `USDC_IDS`). The product code itself is not changed.
 *
 * Guards: the profile applies only in the guarded local mode (`localRehearsal`: the setting and
 * every address on 127.0.0.1, the relay answering 298), and it installs a fetch guard that refuses
 * any URL that is not on this machine, and Hedera SDK clients for testnet or mainnet: any code path
 * that still reaches for a public endpoint fails loudly (and is reported) instead of touching it.
 *
 * What it cannot change (primitive constants, listed in docs/rehearsal.md): `HEDERA_TESTNET_CHAIN_ID`
 * (296) where it is used directly, `WHBAR_TOKEN_ID` (0.0.15058), `ERC8004_AGENT_REGISTRY_TESTNET`.
 */
import { AccountId, Client } from "@hiero-ledger/sdk";
import { hederaTestnet } from "viem/chains";
import { EIP712_DOMAIN, HEDERA_TESTNET, HEDERA_TESTNET_EXTERNAL, PUBLIC_RELAYS } from "@am/sdk";
import { isLocalHostname } from "../../src/localRehearsal.ts";
import { requireLocalNetwork } from "./env.ts";
import { externalBlock, type LocalStandIns } from "./setup.ts";

export const LOCAL_CHAIN_ID = 298;

type Mutable<T> = { -readonly [K in keyof T]: T[K] extends object ? Mutable<T[K]> : T[K] };

/** Every remote URL the product code tried during the run (each one refused). */
export const refusedUrls: string[] = [];

function assertLocalUrl(input: string | URL | Request): void {
  const text = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return; // a relative URL (Hono's app.request): in-process
  }
  if (!isLocalHostname(url.hostname)) {
    refusedUrls.push(`${url.protocol}//${url.host}`);
    throw new Error(`rehearsal fetch guard: ${url.host} is not on this machine (refused)`);
  }
}

let applied = false;

/** Points every testnet constant of the process at the local network. Call once, before importing product code. */
export async function applyLocalProfile(s: LocalStandIns, env?: Record<string, string | undefined>): Promise<void> {
  if (applied) return;
  const local = await requireLocalNetwork(env);

  // 1. no request leaves this machine
  const realFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    assertLocalUrl(input);
    return realFetch(input, init);
  }) as typeof fetch;

  // 2. the Hedera SDK: "testnet" is the local consensus node; mainnet and named networks are refused
  const localNetwork = () => Client.forNetwork({ [local.consensusNode]: AccountId.fromString(local.nodeAccountId) }).setMirrorNetwork([local.mirrorGrpc]);
  const clientStatics = Client as unknown as Record<string, unknown>;
  clientStatics["forTestnet"] = localNetwork;
  clientStatics["forMainnet"] = () => {
    throw new Error("rehearsal: Client.forMainnet refused");
  };
  clientStatics["forPreviewnet"] = () => {
    throw new Error("rehearsal: Client.forPreviewnet refused");
  };
  clientStatics["forName"] = (name: string) => {
    if (name === "testnet") return localNetwork();
    throw new Error(`rehearsal: Client.forName(${name}) refused`);
  };

  // 3. viem's chain object (every wallet client signs with chain.id and checks the relay's chain id)
  const chain = hederaTestnet as unknown as Mutable<typeof hederaTestnet>;
  chain.id = LOCAL_CHAIN_ID as never;
  chain.rpcUrls = { default: { http: [local.jsonRpcUrl] } } as never;

  // 4. the sdk's network constants and EIP-712 domain
  (EIP712_DOMAIN as Mutable<typeof EIP712_DOMAIN>).chainId = LOCAL_CHAIN_ID as never;
  const net = HEDERA_TESTNET as Mutable<typeof HEDERA_TESTNET>;
  net.chainId = LOCAL_CHAIN_ID as never;
  net.mirrorNodeUrl = local.mirrorNodeUrl as never;
  net.hashioUrl = local.jsonRpcUrl as never;
  net.thirdwebUrl = local.jsonRpcUrl as never;
  // HashScan links stay testnet's: the tools' output schemas only accept HashScan URLs (they point nowhere locally)
  for (const relay of PUBLIC_RELAYS as unknown as Array<{ url: string; label: string }>) relay.url = local.jsonRpcUrl;
  const ext = HEDERA_TESTNET_EXTERNAL as unknown as Mutable<ReturnType<typeof externalBlock>>;
  const block = externalBlock(s);
  Object.assign(ext.usdc, block.usdc);
  Object.assign(ext.saucerUsdc, block.saucerUsdc);
  Object.assign(ext.erc8004, block.erc8004);
  Object.assign(ext.saucerswap.swapRouterV2, block.saucerswap.swapRouterV2);
  Object.assign(ext.saucerswap.quoterV2, block.saucerswap.quoterV2);
  Object.assign(ext.saucerswap.routerV1, block.saucerswap.routerV1);
  Object.assign(ext.oracles, block.oracles);
  ext.daimoP256Verifier = block.daimoP256Verifier;

  // 5. the admission's EIP-712 domain (enclave/deploy)
  const deploy = await import("../../../enclave/deploy/src/index.ts");
  (deploy.ADMISSION_DOMAIN as unknown as { chainId: number }).chainId = LOCAL_CHAIN_ID;
  applied = true;
}
