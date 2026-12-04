/**
 * `<name> up`: builds the bridge from the config folder and serves it on 127.0.0.1 only,
 * with a fixed status line in the terminal ("Sent in clear to unverified machines: 0 B · …").
 * It creates the local token if `init` has not (0600 `bridge-token`), reads it once, and requires
 * it on every route (`auth.ts`); the token is never printed.
 */
import { BRAND, type BridgeStatus } from "@am/sdk";
import { serve } from "@hono/node-server";
import type { AddressInfo } from "node:net";
import { privateKeyToAccount } from "viem/accounts";
import { chainReadsFromConfig, type ChainReads } from "../chain.ts";
import { configPath, type ResolvedConfig } from "../config.ts";
import { createLeakCounter, createReceiptStore, formatBytes, type LeakTotals } from "../ledger.ts";
import { createInitWalletSigner, createX402Payer } from "../payments.ts";
import { createFileSpendGuard } from "../spend.ts";
import { ensureBridgeToken, loadInitWallet, readBridgeToken } from "../wallets.ts";
import { createBridgeApp } from "./app.ts";
import { createGatewayClient, describeGateway, type GatewayClient, type PayerHandle } from "./gateway.ts";
import { buildStatus, statusLine } from "./status.ts";

export type BridgeOverrides = {
  fetch?: typeof globalThis.fetch;
  reads?: ChainReads;
  accountOf?: (address: string) => Promise<string | null>;
  getPayer?: () => Promise<PayerHandle>;
  now?: () => number;
};

export type BridgeRuntime = {
  app: ReturnType<typeof createBridgeApp>;
  gateway: GatewayClient;
  status: () => Promise<BridgeStatus>;
};

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

function leaksHtml(status: BridgeStatus, leaks: LeakTotals): string {
  const rows = Object.entries(leaks.byMachine)
    .map(([address, m]) => `<tr><td>${escapeHtml(m.role)}</td><td><code>${escapeHtml(address)}</code></td><td>${escapeHtml(formatBytes(m.encryptedBytes))}</td><td>${m.requests}</td></tr>`)
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(BRAND.displayName)} leak counter</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><style>body{font:15px/1.5 system-ui,sans-serif;margin:24px;max-width:760px}td,th{padding:4px 10px;text-align:left}code{font-size:13px}</style></head>
<body><h1>Leak counter</h1>
<p><strong>Sent in clear to unverified machines: ${escapeHtml(formatBytes(leaks.sentInClearToUnverifiedBytes))}</strong></p>
<p>Encrypted (HPKE) to machines verified on Hedera: ${escapeHtml(formatBytes(leaks.sentEncryptedToVerifiedBytes))} in ${leaks.requests} requests, since ${escapeHtml(leaks.since)}.</p>
<p>Init wallet: ${escapeHtml(status.spend.spentToday)} of ${escapeHtml(status.spend.dailyCap)} USDC today (${escapeHtml(status.spend.perCallCap)} per call).</p>
<table><thead><tr><th>Role</th><th>Machine key</th><th>Sent (before encryption)</th><th>Requests</th></tr></thead><tbody>${rows}</tbody></table>
<p>Our machines receive the content too: what changes is that each one is verified on Hedera before it gets a byte, and so is the GPU behind the gateway. Counted in bytes before encryption; no content is kept.</p>
</body></html>`;
}

/** The bridge, wired to the config folder (and to fakes in tests). `localToken`: the token every route requires. */
export function createBridgeRuntime(config: ResolvedConfig, overrides: BridgeOverrides & { localToken: string }): BridgeRuntime {
  const fetchFn = overrides.fetch ?? globalThis.fetch;
  const now = overrides.now ?? (() => Date.now());
  const chain = overrides.reads ? null : chainReadsFromConfig(config);
  const reads = overrides.reads ?? (chain as NonNullable<typeof chain>).reads;
  const guard = createFileSpendGuard({ path: configPath(config.configDir, "spend"), caps: config.caps, now });
  const leaks = createLeakCounter(configPath(config.configDir, "leaks"), now);
  const receipts = createReceiptStore(configPath(config.configDir, "receipts"));

  let payerHandle: Promise<PayerHandle> | null = null;
  const getPayer =
    overrides.getPayer ??
    (() => {
      payerHandle ??= (async () => {
        const wallet = await loadInitWallet(config.configDir);
        const signer = await createInitWalletSigner(wallet);
        const account = privateKeyToAccount(wallet.privateKey);
        return {
          payer: createX402Payer({ signer, guard, payToReads: reads, fetch: fetchFn }),
          address: wallet.address,
          accountId: wallet.accountId as string,
          signMessage: (message: string) => account.signMessage({ message }),
        };
      })();
      payerHandle.catch(() => {
        payerHandle = null;
      });
      return payerHandle;
    });

  const accountOf = overrides.accountOf ?? (chain ? async (address: string) => (await chain.mirror.getAccount(address))?.account ?? null : undefined);
  const gateway = createGatewayClient({
    gatewayUrl: config.gatewayUrl,
    gatewayKey: config.gatewayKey,
    reads,
    fetch: fetchFn,
    getPayer,
    leaks,
    receipts,
    creditsPath: configPath(config.configDir, "credits"),
    perCallCap: config.caps.perCall,
    ...(accountOf ? { accountOf } : {}),
    now,
  });
  const status = async () => buildStatus({ leaks: await leaks.read(), spentToday: await guard.spentToday(), caps: guard.caps, gateway: gateway.status(), now: now() });
  const app = createBridgeApp({
    port: config.bridgePort,
    gateway,
    status,
    leaksPage: async () => leaksHtml(await status(), await leaks.read()),
    localToken: overrides.localToken,
  });
  return { app, gateway, status };
}

export type RunningBridge = { url: string; port: number; runtime: BridgeRuntime; close: () => Promise<void> };

/** Serves the bridge on 127.0.0.1 (never another interface). `port: 0` picks a free port (tests). */
export async function startBridge(
  config: ResolvedConfig,
  options: BridgeOverrides & { port?: number; log?: (line: string) => void; statusLine?: (line: string) => void; statusEveryMs?: number } = {},
): Promise<RunningBridge> {
  const log = options.log ?? ((line: string) => console.log(line));
  // The fixed status line (rewritten in place on a terminal), "Sent in clear to unverified machines: 0 B · …".
  const writeStatus = options.statusLine ?? ((line: string) => log(`  ${line}`));
  const requestedPort = options.port ?? config.bridgePort;
  // The Host check needs the real port (port 0 picks one): the app is built once it is known.
  let app: BridgeRuntime["app"] | null = null;
  const server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    const s = serve(
      {
        fetch: (request) => (app === null ? new Response("starting", { status: 503 }) : app.fetch(request)),
        hostname: "127.0.0.1",
        port: requestedPort,
        overrideGlobalObjects: false,
      },
      () => resolve(s),
    );
    s.once("error", reject);
  });
  const port = (server.address() as AddressInfo).port;
  // The local token: created here when `init` has not run yet (init keeps an existing one), read once.
  let localToken: string | null;
  try {
    await ensureBridgeToken(config.configDir);
    localToken = await readBridgeToken(config.configDir);
  } catch (error) {
    server.close();
    throw error;
  }
  if (localToken === null) {
    server.close();
    throw new Error(`${configPath(config.configDir, "bridgeToken")} is not a valid local token: delete it, then run "${BRAND.name} init" again`);
  }
  const runtime = createBridgeRuntime({ ...config, bridgePort: port }, { ...options, localToken });
  app = runtime.app;
  const url = `http://127.0.0.1:${port}`;

  log(`${BRAND.displayName} bridge on ${url} (127.0.0.1 only)`);
  log(`  OpenAI:    ${url}/v1   ·   Anthropic: ${url}   ·   status: ${url}/local/status`);
  log(`  Every request needs the local token (${configPath(config.configDir, "bridgeToken")}): "${BRAND.name} claude" and OpenCode's config send it`);
  try {
    await runtime.gateway.ensureVerified();
  } catch {
    // shown below; every request re-checks before sending anything
  }
  log(`  ${describeGateway(runtime.gateway.status())}`);

  let timer: NodeJS.Timeout | null = null;
  const every = options.statusEveryMs ?? 15_000;
  if (every > 0) {
    const print = async () => {
      try {
        writeStatus(statusLine(await runtime.status()));
      } catch {
        // never stop the bridge for the status line
      }
    };
    await print();
    timer = setInterval(() => void print(), every);
    timer.unref();
  }
  return {
    url,
    port,
    runtime,
    close: () =>
      new Promise<void>((resolve) => {
        if (timer) clearInterval(timer);
        server.close(() => resolve());
      }),
  };
}
