/**
 * Running a machine for real: the environment of the compose (in the clear, so measured in the
 * compose hash) plus the secrets Phala passes encrypted (`allowed_envs`). Nothing here holds a
 * key: the machine's keys are drawn in memory by `createMachineKeys`.
 *
 * | Variable | Default | What |
 * |---|---|---|
 * | `PORT` | 8080 | the HTTP port |
 * | `PUBLIC_URL` | none | the machine's public URL (agentURI, 402 resources); without it, no ERC-8004 step |
 * | `IMAGE_VERSION` | `dev` | shown in `/attestation` |
 * | `ENCLAVE_REGISTRY` | none | `EnclaveRegistry`'s address; without it the machine is never admitted (fail closed) |
 * | `MACHINE_OPERATOR` | none | the operator the machine names on `EnclaveRegistry` once admitted (`setOperator`, may revoke it) |
 * | `HEDERA_JSON_RPC_URL` | Hashio | the first JSON-RPC relay |
 * | `HEDERA_JSON_RPC_BACKUP_URL` | none | a keyed backup relay (secret: encrypted env only) |
 * | `MIRROR_NODE_URL` | testnet mirror | reads |
 * | `FACILITATOR_URLS` | Blocky402, x402.org, Launa | x402 facilitators, in order, comma separated |
 * | `TEE` | `dstack` | `mock` runs without a TEE (never admissible: its quote has no signature) |
 * | `DSTACK_ENDPOINT` | the socket | dstack's guest agent |
 * | `VM_COST_MICRO_USD_PER_DAY` | 1460000 | the VM's declared daily cost (tdx.small with 20 GB, spec S2 § 4) |
 *
 * An empty value means unset (Docker Compose gives `""` for an optional secret the env file does
 * not set: `src/env.ts`), except `ENCLAVE_REGISTRY` and `FACILITATOR_URLS`, which stop the machine
 * when empty (`MACHINE_ENV_REFUSE_EMPTY`): an empty registry or facilitator list is a broken
 * compose, never "use the default".
 */
import { createServer } from "node:http";
import { createJsonRpcClient, createMirrorNodeClient, HEDERA_TESTNET, serverRelays } from "@am/sdk";
import { serve } from "@hono/node-server";
import { z } from "zod";
import { createAdmissionReader, createRegistryOperatorOps, type AdmissionReader } from "./admission.ts";
import { createDstackAttester } from "./attestation/dstack.ts";
import { createMockAttester } from "./attestation/mock.ts";
import { parseMachineEnv, type RawEnv } from "./env.ts";
import { createErc8004Ops } from "./erc8004.ts";
import { createHederaOps } from "./hedera.ts";
import { createMachineKeys } from "./keys.ts";
import type { Logger } from "./log.ts";
import { Machine, type MachineConfig } from "./machine.ts";
import { createPayerDirectory } from "./payers.ts";
import { mirrorSettlementLookup } from "./settlementLookup.ts";
import { DEFAULT_FACILITATOR_URLS, facilitatorsFromUrls, PaymentGate } from "./x402.ts";

const Address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

export const MachineEnvSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65_535).default(8080),
  PUBLIC_URL: z.url({ protocol: /^https?$/ }).optional(),
  IMAGE_VERSION: z.string().min(1).max(64).default("dev"),
  ENCLAVE_REGISTRY: Address.optional(),
  MACHINE_OPERATOR: Address.optional(),
  HEDERA_JSON_RPC_URL: z.url().default(HEDERA_TESTNET.hashioUrl),
  HEDERA_JSON_RPC_BACKUP_URL: z.url().optional(),
  MIRROR_NODE_URL: z.url().default(HEDERA_TESTNET.mirrorNodeUrl),
  FACILITATOR_URLS: z
    .string()
    .default(DEFAULT_FACILITATOR_URLS.join(","))
    .transform((v) => v.split(",").map((s) => s.trim()).filter((s) => s.length > 0))
    .refine((list) => list.length > 0, "at least one facilitator"),
  TEE: z.enum(["dstack", "mock"]).default("dstack"),
  DSTACK_ENDPOINT: z.string().optional(),
  VM_COST_MICRO_USD_PER_DAY: z.coerce.bigint().default(1_460_000n),
});
export type MachineEnv = z.infer<typeof MachineEnvSchema>;

/** The kit's settings that an empty value refuses instead of leaving unset (see the table above). */
export const MACHINE_ENV_REFUSE_EMPTY = ["ENCLAVE_REGISTRY", "FACILITATOR_URLS"] as const;

/** Reads the environment, an empty value meaning unset (throws with the names of the bad variables, never their values). */
export function readMachineEnv(env: RawEnv = process.env): MachineEnv {
  return parseMachineEnv(MachineEnvSchema, env, { refuseEmpty: MACHINE_ENV_REFUSE_EMPTY });
}

/** The JSON-RPC relays of a machine, in order: `HEDERA_JSON_RPC_URL`, the keyed backup, then the sdk's last resort. */
export function machineRelays(env: MachineEnv): ReturnType<typeof serverRelays> {
  const relays = serverRelays(env.HEDERA_JSON_RPC_BACKUP_URL ?? null);
  relays[0] = { url: env.HEDERA_JSON_RPC_URL, label: "primary" };
  return relays;
}

/** The relay URLs alone (for the viem and hiero clients a role adds). */
export function machineRpcUrls(env: MachineEnv): string[] {
  return machineRelays(env).map((r) => (typeof r === "string" ? r : r.url));
}

/** A machine with its real edges: dstack, Hedera (hiero SDK and mirror node), the relays, the facilitators. */
export async function createMachineFromEnv(
  config: Omit<MachineConfig, "publicUrl" | "imageVersion" | "enclaveRegistry" | "operator">,
  env: MachineEnv,
  log: Logger,
): Promise<Machine> {
  const keys = await createMachineKeys();
  if (env.TEE === "mock") log.warn("machine.tee.mock", { reason: "no TEE: this machine can never be admitted" });
  const attester = env.TEE === "mock" ? createMockAttester({ dstackVersion: "mock" }) : createDstackAttester(env.DSTACK_ENDPOINT ? { endpoint: env.DSTACK_ENDPOINT } : {});
  const relays = machineRelays(env);
  const rpc = createJsonRpcClient({ relays });
  const admission: AdmissionReader = env.ENCLAVE_REGISTRY
    ? createAdmissionReader({ rpc, enclaveRegistry: env.ENCLAVE_REGISTRY })
    : { isAdmitted: async () => false };
  if (!env.ENCLAVE_REGISTRY) log.error("machine.config", { reason: "ENCLAVE_REGISTRY is not set: never admitted" });
  const mirror = createMirrorNodeClient({ baseUrl: env.MIRROR_NODE_URL });
  let machine: Machine | null = null;
  // a lost facilitator answer: the payer's own transaction looked up on the mirror node (docs/chaos.md § 3, C1)
  const settlementLookup = mirrorSettlementLookup({ mirror: createMirrorNodeClient({ baseUrl: env.MIRROR_NODE_URL, timeoutMs: 4_000 }) });
  const payments = new PaymentGate({ facilitators: facilitatorsFromUrls(env.FACILITATOR_URLS), payTo: () => machine?.payTo ?? null, log, settlementLookup });
  const rpcUrls = machineRpcUrls(env);
  machine = await Machine.create(
    { ...config, publicUrl: env.PUBLIC_URL ?? null, imageVersion: env.IMAGE_VERSION, enclaveRegistry: env.ENCLAVE_REGISTRY ?? null, operator: env.MACHINE_OPERATOR ?? null },
    {
      keys,
      attester,
      hedera: createHederaOps({ keys, mirrorBaseUrl: env.MIRROR_NODE_URL }),
      admission,
      erc8004: createErc8004Ops({ keys, rpcUrls }),
      registry: env.ENCLAVE_REGISTRY ? createRegistryOperatorOps({ keys, rpcUrls, enclaveRegistry: env.ENCLAVE_REGISTRY }) : null,
      payments,
      payers: createPayerDirectory({ mirror }),
      log,
    },
  );
  return machine;
}

/** Serves a machine's app on a port (Node's HTTP server; the routes read bodies under their own limits). */
export function serveMachine(machine: Machine, port: number, log: Logger): { close(): void } {
  const server = serve({ fetch: machine.app.fetch, port, createServer });
  log.info("machine.listening", { port, role: machine.config.role });
  return { close: () => server.close() };
}
