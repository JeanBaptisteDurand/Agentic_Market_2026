/**
 * Wiring the fleet host in the enclave: the kit (`@am/enclave-kit`) gives the identity, the HPKE
 * key and the attestation (`hostKitOf(machine)`); this module adds the Hedera adapters and serves
 * the API. The machine's entry point is `main.ts` (through `bootFleetHost` in `boot.ts`).
 *
 * ```ts
 * const machine = await createMachineFromEnv({ role: "fleet-host", identity }, env, log);
 * await startFleetHostService(hostKitOf(machine), { deployments, port: 8080, replays: new ReplayGuard(), fallback: machine.app.fetch });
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
import { createFleetHost, type FleetHost, type FleetHostDeployments, type FleetHostOptions } from "./host/fleetHost.ts";
import type { AgentEvm, AgentHcs, HostKit, HostReads } from "./kit.ts";
import { createFleetHostServer, type FleetHostServerOptions } from "./server.ts";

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
  /** Who may launch (`FleetHostOptions.launchAuth`); default: the owner's signature required, 3 live agents per owner, any owner. */
  launchAuth?: FleetHostOptions["launchAuth"];
  /** Launches reading the chain at once, and a minute (`FleetHostOptions.launchLimits`). */
  launchLimits?: FleetHostOptions["launchLimits"];
  pollMs?: number;
  log?: (event: string, fields?: Record<string, string | number | boolean | null>) => void;
  /** The kit's replay guard on the sealed endpoint (`new ReplayGuard()` of `@am/enclave-kit`). */
  replays?: FleetHostServerOptions["replays"];
  /** The kit machine's app (`machine.app.fetch`): its renewal and registration routes. */
  fallback?: FleetHostServerOptions["fallback"];
  /** Tests only: the Hedera edges (default: the relays, the mirror node and the Hiero SDK). */
  adapters?: { reads: HostReads; hcs: AgentHcs; evm: AgentEvm };
  /** Tests only: the clock of the host (unix seconds). */
  now?: () => number;
};

export async function startFleetHostService(kit: HostKit, config: FleetHostServiceConfig): Promise<{ host: FleetHost; server: Server; close(): Promise<void> }> {
  const rpc = createJsonRpcClient({ relays: config.relays ?? PUBLIC_RELAYS });
  const mirror = createMirrorNodeClient({ baseUrl: config.mirrorNodeUrl ?? HEDERA_TESTNET.mirrorNodeUrl });
  const host = createFleetHost({
    kit,
    reads: config.adapters?.reads ?? createHostReads({ rpc, mirror }),
    hcs: config.adapters?.hcs ?? createHieroAgentHcs(),
    evm: config.adapters?.evm ?? createRelayEvm({ rpc, mirror }),
    ...(config.now !== undefined ? { now: config.now } : {}),
    deployments: deploymentsForHost(config.deployments),
    ai: config.ai ?? null,
    agentPageBaseUrl: config.agentPageBaseUrl ?? null,
    ...(config.maxAgents !== undefined ? { maxAgents: config.maxAgents } : {}),
    ...(config.launchAuth !== undefined ? { launchAuth: config.launchAuth } : {}),
    ...(config.launchLimits !== undefined ? { launchLimits: config.launchLimits } : {}),
    ...(config.log !== undefined ? { log: config.log } : {}),
  });
  const server = createFleetHostServer({
    host,
    kit,
    ...(config.log !== undefined ? { log: config.log } : {}),
    ...(config.replays !== undefined ? { replays: config.replays } : {}),
    ...(config.fallback !== undefined ? { fallback: config.fallback } : {}),
  });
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
