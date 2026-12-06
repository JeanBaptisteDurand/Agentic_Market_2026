/**
 * The fleet host on the enclave kit (spec S2 § 1, spec S6; ARCHITECTURE F1, F7, F9):
 *
 * - the kit's `Machine` (role `fleet-host`) holds the host key and the HPKE key, born in memory,
 *   the Intel proof, and runs the boot (funding, `ledger-<agent>`, admission, operator, ERC-8004);
 * - the host gets them as its `HostKit` (`hostKitOf(machine)`): the key signs birth certificates,
 *   only its signing function leaves the kit;
 * - the host serves its API on the machine's port (`startFleetHostService`), with the kit's replay
 *   guard on its sealed endpoint and the kit's renewal and registration routes passed through;
 * - with a gateway configured, each agent buys its AI decision there (`createGatewayAiDecider`:
 *   I1, I16 before signing, the receipt check).
 *
 * The agents' HCS writes stay on the host's own Hiero writer (`createHieroAgentHcs`): the kit's
 * writer (`createHederaOps`) takes `MachineKeys` and builds a `PrivateKey` from the raw key bytes,
 * where an agent key never gives them (it signs through `setOperatorWith`).
 */
import type { Server } from "node:http";
import { createJsonRpcClient, createMirrorNodeClient, requireContract, type Deployments, type RelayEndpoint } from "@am/sdk";
import { hostKitOf, ReplayGuard, type Logger, type Machine } from "@am/enclave-kit";
import { chainReadsFrom, type ChainReads } from "@am/cli/gateway-client";
import type { FleetHostEnv } from "./env.ts";
import type { AiDecider } from "./host/ai.ts";
import type { FleetHost } from "./host/fleetHost.ts";
import { createGatewayAiDecider, tokenBalanceReader } from "./host/gatewayAi.ts";
import type { AgentEvm, AgentHcs, HostKit, HostReads } from "./kit.ts";
import { startFleetHostService } from "./service.ts";
import { lower, type Address } from "./chain/evm.ts";

export const FLEET_HOST_ROLE = "fleet-host";

export type BootFleetHostOptions = {
  machine: Machine;
  deployments: Deployments;
  env: FleetHostEnv;
  port: number;
  hostname?: string;
  relays: readonly RelayEndpoint[];
  mirrorNodeUrl: string;
  log: Logger;
  /** Tests only: the Hedera edges of the host, the chain reads and the HTTP client of the AI decision. */
  adapters?: { reads: HostReads; hcs: AgentHcs; evm: AgentEvm };
  chain?: ChainReads;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
};

export type BootedFleetHost = { kit: HostKit; host: FleetHost; server: Server; ai: AiDecider | null; close(): Promise<void> };

export class BootError extends Error {
  override name = "BootError";
}

export async function bootFleetHost(options: BootFleetHostOptions): Promise<BootedFleetHost> {
  const { machine, deployments, env, log } = options;
  if (machine.config.role !== FLEET_HOST_ROLE) throw new BootError(`the machine's role is ${machine.config.role}, not ${FLEET_HOST_ROLE}`);
  const registry = lower(requireContract(deployments, "EnclaveRegistry").address);
  // The registry the kit watches (measured in the compose) is the one the host reads.
  if (machine.config.enclaveRegistry === null || lower(machine.config.enclaveRegistry) !== registry) {
    throw new BootError("ENCLAVE_REGISTRY is not the EnclaveRegistry of the deployments file");
  }
  const kit: HostKit = hostKitOf(machine);
  const rpc = createJsonRpcClient({ relays: options.relays });
  const mirror = createMirrorNodeClient({ baseUrl: options.mirrorNodeUrl });

  let ai: AiDecider | null = null;
  if (env.GATEWAY_URL !== undefined) {
    const chain =
      options.chain ??
      chainReadsFrom({
        rpc,
        mirror,
        contracts: {
          enclaveRegistry: registry,
          skillRegistry: deployments.contracts["SkillRegistry"]?.address ?? null,
          receiptVotes: deployments.contracts["ReceiptVotes"]?.address ?? null,
        },
        identityRegistry: lower(deployments.external.erc8004.identity),
      });
    const ethCall = options.adapters?.reads.ethCall ?? ((call: { to: Address; data: `0x${string}` }) => rpc.ethCall(call));
    ai = createGatewayAiDecider({
      gatewayUrl: env.GATEWAY_URL,
      gatewayKey: env.GATEWAY_KEY ?? null,
      model: env.AI_MODEL,
      chain,
      usdcBalanceOf: tokenBalanceReader(ethCall, lower(deployments.external.usdc.address)),
      maxPricePerDecision: env.AI_MAX_PRICE,
      dailyCap: env.AI_DAILY_CAP ?? null,
      ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
      log: (event, fields) => log.info(`fleet.${event}`, fields),
    });
  } else {
    log.warn("fleet.ai.off", { reason: "GATEWAY_URL is not set: agents decide by their rule alone" });
  }

  const service = await startFleetHostService(kit, {
    deployments,
    port: options.port,
    ...(options.hostname !== undefined ? { hostname: options.hostname } : {}),
    relays: options.relays,
    mirrorNodeUrl: options.mirrorNodeUrl,
    ai,
    agentPageBaseUrl: env.AGENT_PAGE_BASE_URL ?? null,
    maxAgents: env.MAX_AGENTS,
    // Launches are always signed by the vault's owner here (no setting turns it off).
    launchAuth: {
      required: true,
      ownerAllowlist: env.OWNER_ALLOWLIST ?? null,
      maxAgentsPerOwner: env.MAX_AGENTS_PER_OWNER,
      // The open host (no allowlist): one live agent per owner outside the team, the reserved slots for the team.
      teamOwners: env.TEAM_OWNERS ?? null,
      maxAgentsPerOpenOwner: env.MAX_AGENTS_PER_OPEN_OWNER,
      reservedTeamSlots: env.RESERVED_TEAM_SLOTS,
    },
    launchLimits: { inFlight: env.LAUNCH_IN_FLIGHT, perMinute: 20 },
    pollMs: env.POLL_MS,
    log: (event, fields) => log.info(`fleet.${event}`, fields),
    replays: new ReplayGuard(),
    fallback: (request) => machine.app.fetch(request),
    ...(options.adapters !== undefined ? { adapters: options.adapters } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
  log.info("fleet.listening", { port: options.port, ai: ai !== null });
  return { kit, host: service.host, server: service.server, ai, close: service.close };
}
