/**
 * The data seller's entry point, in its sealed machine (`node enclave/data-seller/src/main.ts`).
 * Environment: the kit's (`readMachineEnv`) and the data seller's (`env.ts`), all in the clear in
 * the compose except the kit's optional secrets (`PUBLIC_URL`, `HEDERA_JSON_RPC_BACKUP_URL`,
 * `MACHINE_OPERATOR`), passed encrypted.
 */
import { createLogger, readMachineEnv, serveMachine } from "@am/enclave-kit";
import { readDataSellerEnv } from "./env.ts";
import { createDataSellerFromEnv } from "./runtime.ts";

async function main(): Promise<void> {
  const log = createLogger({ base: { role: "data-seller" } });
  const env = readMachineEnv();
  const ds = readDataSellerEnv();
  const { machine, pricing } = await createDataSellerFromEnv(env, ds, log);
  serveMachine(machine, env.PORT, log);
  // the price follows the balance; it changes nothing before the first sale (armed by it)
  pricing.start(ds.BALANCE_CHECK_MS);
  await machine.start();
}

main().catch((error: unknown) => {
  // The reason only: never an environment value.
  process.stderr.write(`data seller stopped: ${error instanceof Error ? error.message : "unknown error"}\n`);
  process.exit(1);
});
