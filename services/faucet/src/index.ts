/** `@am/faucet`: the demo credit (spec S4 § 3, invariant I12). See README.md. */
export { createFaucetApp, DEFAULT_FAUCET_OPTIONS, DAY_MS, type FaucetAppDeps, type FaucetOptions } from "./app.ts";
export { limitKeyOf, socketAddress, forwardedAddress, type ClientAddress } from "./clientKey.ts";
export { loadConfig, type FaucetConfig } from "./config.ts";
export { startFaucet, type RunningFaucet } from "./server.ts";
export { FaucetStore, ServedLineSchema, type ServedLine } from "./store.ts";
export { hederaTransfer, sentOfExecuteError, TransferError, type FaucetTransfer, type Grant, type GrantResult } from "./transfer.ts";
