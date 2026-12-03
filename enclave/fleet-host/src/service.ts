/**
 * Wiring the fleet host in the enclave: the kit (lane A) gives the identity, the HPKE key and the
 * attestation; this module adds the Hedera adapters and serves the API.
 *
 * ```ts
 * import { startFleetHostService } from "@am/fleet-host";
 * const kit = await loadKitFromEnclaveKit();   // lane A: identity, hpke, attestation (role "fleet-host")
 * await startFleetHostService(kit, { deployments, port: 8080 });
 * ```
 */
import type { Server } from "node:http";
import {
  createJsonRpcClient,
  createMirrorNodeClient,
  HEDERA_TESTNET,
  PUBLIC_RELAYS,
  requireContract,
  type Deployments,
  type RelayEndpoint,
} from "@am/sdk";
import { createHieroAgentHcs, createHostReads, createRelayEvm } from "./adapters/hedera.ts";
import { lower } from "./chain/evm.ts";
import type { AiDecider } from "./host/ai.ts";
import { createFleetHost, type FleetHost, type FleetHostDeployments } from "./host/fleetHost.ts";
import type { HostKit } from "./kit.ts";
import { createFleetHostServer } from "./server.ts";

/** The addresses the host needs, from `deployments/hedera-testnet.json`. */
export function deploymentsForHost(deployments: Deployments): FleetHostDeployments {
  const e = deployments.external;
  return {
    enclaveRegistry: lower(requireContract(deployments, "EnclaveRegistry").address),
    erc8004Identity: lower(e.erc8004.identity),
    chainlinkHbarUsd: lower(e.oracles.chainlinkHbarUsd),
    supraPush: lower(e.oracles.supraPush),
    quoterV2: lower(e.saucerswap.quoterV2.address),
    routerV1: lower(e.saucerswap.routerV1.address),
    saucerUsdc: { tokenId: e.saucerUsdc.tokenId, address: lower(e.saucerUsdc.address) },
    usdc: { tokenId: e.usdc.tokenId, address: lower(e.usdc.address) },
  };
}

export type FleetHostServiceConfig = {
  deployments: Deployments;
  port: number;
  /** Default `0.0.0.0` (inside the VM). */
  hostname?: string;
  /** Server side: Hashio, the keyed backup relay from the VM's env, thirdweb (`serverRelays`). */
  relays?: readonly RelayEndpoint[];
  mirrorNodeUrl?: string;
  ai?: AiDecider | null;
  agentPageBaseUrl?: string | null;
  maxAgents?: number;
  pollMs?: number;
  log?: (event: string, fields?: Record<string, string | number | boolean | null>) => void;
};

export async function startFleetHostService(kit: HostKit, config: FleetHostServiceConfig): Promise<{ host: FleetHost; server: Server; close(): Promise<void> }> {
  const rpc = createJsonRpcClient({ relays: config.relays ?? PUBLIC_RELAYS });
  const mirror = createMirrorNodeClient({ baseUrl: config.mirrorNodeUrl ?? HEDERA_TESTNET.mirrorNodeUrl });
  const host = createFleetHost({
    kit,
    reads: createHostReads({ rpc, mirror }),
    hcs: createHieroAgentHcs(),
    evm: createRelayEvm({ rpc, mirror }),
    deployments: deploymentsForHost(config.deployments),
    ai: config.ai ?? null,
    agentPageBaseUrl: config.agentPageBaseUrl ?? null,
    ...(config.maxAgents !== undefined ? { maxAgents: config.maxAgents } : {}),
    ...(config.log !== undefined ? { log: config.log } : {}),
  });
  const server = createFleetHostServer({ host, kit, ...(config.log !== undefined ? { log: config.log } : {}) });
  await new Promise<void>((resolve) => server.listen(config.port, config.hostname ?? "0.0.0.0", resolve));
  host.start(config.pollMs ?? 5000);
  return {
    host,
    server,
    close: () =>
      new Promise<void>((resolve) => {
        host.stop();
        server.close(() => resolve());
      }),
  };
}
