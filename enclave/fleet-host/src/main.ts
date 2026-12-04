/**
 * The fleet host's entry point, in its sealed machine (`node enclave/fleet-host/src/main.ts`),
 * role `fleet-host`. Environment: the kit's (`readMachineEnv`) and the host's (`env.ts`).
 *
 * Order: the deployments file (absent: "not deployed yet", the process stops); the kit's machine
 * (keys in memory, Intel proof); the host's API on the machine's port; then the kit's boot in the
 * background (funding, `ledger-<agent>`, admission, operator, ERC-8004). Owners' tools check the
 * admission on Hedera before they send anything (I1), so serving before it is harmless.
 */
import { BRAND, serverRelays } from "@am/sdk";
import { createLogger, createMachineFromEnv, readMachineEnv } from "@am/enclave-kit";
import { bootFleetHost, FLEET_HOST_ROLE } from "./boot.ts";
import { loadHostDeployments } from "./deployments.ts";
import { readFleetHostEnv } from "./env.ts";

async function main(): Promise<void> {
  const log = createLogger({ base: { role: FLEET_HOST_ROLE } });
  const env = readMachineEnv();
  const fleetEnv = readFleetHostEnv();
  const deployments = await loadHostDeployments(fleetEnv.DEPLOYMENTS_FILE);
  const publicUrl = env.PUBLIC_URL?.replace(/\/+$/, "");
  const machine = await createMachineFromEnv(
    {
      role: FLEET_HOST_ROLE,
      identity: {
        name: `${BRAND.displayName} fleet host`,
        description: "Hosts online agents on Hedera testnet: each agent is born here with its own key, bound by its owner's vault, and pays for its own AI decisions in x402. Runs the owner's rule; recommends nothing.",
        services: publicUrl ? [{ name: "fleet-host", endpoint: `${publicUrl}/sealed/v1` }, { name: "tee-attestation", endpoint: `${publicUrl}/attestation` }] : [],
      },
    },
    env,
    log,
  );
  const relays = serverRelays(env.HEDERA_JSON_RPC_BACKUP_URL ?? null);
  relays[0] = { url: env.HEDERA_JSON_RPC_URL, label: "primary" };
  await bootFleetHost({ machine, deployments, env: fleetEnv, port: env.PORT, relays, mirrorNodeUrl: env.MIRROR_NODE_URL, log });
  await machine.start();
}

main().catch((error: unknown) => {
  // The reason only: never an environment value.
  process.stderr.write(`fleet host stopped: ${error instanceof Error ? error.message : "unknown error"}\n`);
  process.exit(1);
});
