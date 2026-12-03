import { createMirrorNodeClient } from "@am/sdk";
import { USDC_TOKEN_ID, loadConfig } from "./config.ts";
import { startFaucet } from "./server.ts";
import { FaucetStore } from "./store.ts";
import { hederaTransfer } from "./transfer.ts";

// The demo credit (spec S4 § 3). Run: node src/main.ts. It prints its start-up line only.
const config = loadConfig(process.env);
const mirror = createMirrorNodeClient({ baseUrl: config.mirrorNodeUrl });
const transfer = config.account
  ? await hederaTransfer({
      ...config.account,
      usdcTokenId: USDC_TOKEN_ID,
      accountOf: async (evm) => (await mirror.getAccount(evm))?.account ?? null,
    })
  : null;
const running = await startFaucet({ store: new FaucetStore(config.stateDir), transfer, options: config.options, host: config.host, port: config.port, trustProxy: config.trustProxy });
console.log(`faucet listening on ${running.origin}${transfer ? ` (funder ${transfer.funder})` : " (not configured: POST / answers 503)"}`);

const stop = () => {
  transfer?.close();
  void running.close().then(() => process.exit(0));
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
