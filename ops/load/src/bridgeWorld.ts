/**
 * The local bridge (`sealcell up`) in front of the real gateway, both on 127.0.0.1 HTTP servers:
 * the bridge's own app, gateway client, x402 payer (I11 caps, I16), credit packs and receipts; the
 * gateway of `gatewayWorld.ts`. The init wallet signs mock payments the kit's mock facilitator
 * accepts. Nothing leaves the machine: the gateway's public URL is routed to its local server.
 */
import { join } from "node:path";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { ChainReads } from "../../../packages/cli/src/chain.ts";
import { configPath, envName, resolveConfig } from "../../../packages/cli/src/config.ts";
import { createX402Payer } from "../../../packages/cli/src/payments.ts";
import { createFileSpendGuard } from "../../../packages/cli/src/spend.ts";
import { startBridge, type RunningBridge } from "../../../packages/cli/src/bridge/up.ts";
import { readBridgeToken } from "../../../packages/cli/src/wallets.ts";
import { gatewayWorld, payerAccount, payerAddress, type GatewayWorld } from "./gatewayWorld.ts";

const GATEWAY_URL = "https://gateway.example";

export type BridgeWorld = {
  gateway: GatewayWorld;
  bridge: RunningBridge;
  /** The bridge's local token header (it requires it on every route). */
  auth: { authorization: string };
  /** The init wallet's payments signed so far (credit packs and per-call payments). */
  signed(): number;
  spentToday(): Promise<bigint>;
  close(): Promise<void>;
};

export async function bridgeWorld(options: { capDaily?: string; capPerCall?: string; providerDelayMs?: number } = {}): Promise<BridgeWorld> {
  const gateway = await gatewayWorld({ payers: 1, providerDelayMs: options.providerDelayMs ?? 0 });
  const keys = gateway.machine.keys;
  const reads: ChainReads = {
    chainId: async () => 296,
    isAdmitted: async (address, role) => address.toLowerCase() === keys.address && role === "inference",
    admissionOf: async (address) => (address.toLowerCase() === keys.address ? { hpkeKey: keys.hpkePublicKey, admittedAt: 1, expiresAt: Math.floor(Date.now() / 1000) + 86_400 } : null),
    evmAddressOf: async (id) => (id === gateway.machine.payTo ? keys.address : null),
    agentWalletOf: async (id) => (id === 212n ? keys.address : null),
    skillLatest: async () => null,
    skillGet: async () => null,
    receiptUsed: async () => false,
    averageRatingX100: async () => 0n,
  };
  // the gateway's public URL, routed to its local server (with the caller's signal: a hang-up goes through)
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin !== GATEWAY_URL) throw new Error(`load test: no route to ${url.origin}`);
    return fetch(new Request(`${gateway.origin}${url.pathname}${url.search}`, request));
  }) as typeof globalThis.fetch;

  const home = await mkdtemp(join(tmpdir(), "load-bridge-"));
  const configDir = join(home, "cfg");
  const env: Record<string, string> = { HOME: home, [envName("CONFIG_DIR")]: configDir, [envName("GATEWAY_URL")]: GATEWAY_URL };
  if (options.capDaily) env[envName("CAP_DAILY")] = options.capDaily;
  if (options.capPerCall) env[envName("CAP_PER_CALL")] = options.capPerCall;
  const config = await resolveConfig({ env, home });
  let signed = 0;
  const signer: Parameters<typeof createX402Payer>[0]["signer"] = { accountId: payerAccount(0), createPartiallySignedTransferTransaction: async () => `mock-ok#${++signed}` };
  const guard = createFileSpendGuard({ path: configPath(configDir, "spend"), caps: config.caps });
  // the mock facilitator accepts `mock-ok`: each signed transfer is distinct (`#n`), not one replayed
  const verify = gateway.facilitator.verify.bind(gateway.facilitator);
  const settle = gateway.facilitator.settle.bind(gateway.facilitator);
  const mockTx = (payload: { payload: Record<string, unknown> }) => ({ ...payload.payload, transaction: String(payload.payload["transaction"]).split("#")[0], payer: payerAccount(0) });
  gateway.facilitator.verify = async (payload, requirements) => verify({ ...payload, payload: mockTx(payload) }, requirements);
  gateway.facilitator.settle = async (payload, requirements) => settle({ ...payload, payload: mockTx(payload) }, requirements);
  const bridge = await startBridge(config, {
    port: 0,
    fetch: fetchFn,
    reads,
    accountOf: async () => gateway.machine.payTo,
    // payer 0 of the gateway's directory: the receipts name its address
    getPayer: async () => ({ payer: createX402Payer({ signer, guard, payToReads: reads, fetch: fetchFn }), address: payerAddress(0) as `0x${string}`, accountId: payerAccount(0) }),
    log: () => undefined,
    statusLine: () => undefined,
    statusEveryMs: 0,
  });
  const token = await readBridgeToken(configDir);
  if (token === null) throw new Error("the bridge started without its local token");
  return {
    gateway,
    bridge,
    auth: { authorization: `Bearer ${token}` },
    signed: () => signed,
    spentToday: () => guard.spentToday(),
    async close() {
      await bridge.close();
      await gateway.close();
    },
  };
}
