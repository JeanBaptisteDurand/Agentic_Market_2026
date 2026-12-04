/**
 * Running a skill machine for real: the kit's machine (its environment, `readMachineEnv`), with
 * the kit's x402 server extended by one hook (`SettlingPaymentGate`), then the gate.
 *
 * Environment, beyond the kit's (all in the clear in the compose, so measured):
 * | Variable | What |
 * |---|---|
 * | `SKILL_GATE_CONFIG` | the gate config (`skills/<id>/machine/gate.json`), JSON |
 * | `SKILL_MANIFEST_B64` | the manifest's exact bytes, base64 (its keccak256 must be on `SkillRegistry`) |
 * | `SKILL_REGISTRY` | `SkillRegistry`'s address |
 * | `GATEWAY_URL` | the inference gateway (video-cut's plan purchase) |
 * | `SKILL_IN_DIR`, `SKILL_OUT_DIR`, `SKILL_CTL_DIR` | the shared folders (`/in`, `/out`, `/ctl`) |
 *
 * `createMachineFromEnv` of the kit builds its own `PaymentGate`; the wiring below is the same,
 * with ours (see the journal's requests: a hook in the kit would remove this copy).
 */
import { MAX_INNER_BODY_BYTES, createAdmissionReader, createDstackAttester, createErc8004Ops, createHederaOps, createMachineKeys, createMockAttester, createPayerDirectory, createRegistryOperatorOps, facilitatorsFromUrls, Machine, type Logger, type MachineConfig, type MachineEnv } from "@am/enclave-kit";
import { createJsonRpcClient, createMirrorNodeClient, HEDERA_TESTNET_EXTERNAL, serverRelays } from "@am/sdk";
import { createClientHederaSigner, PrivateKey } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { z } from "zod";
import { createGateChainReads, type GateChainReads } from "./chain.ts";
import { loadSkill, type LoadedSkill } from "./config.ts";
import { loadDriver, SkillGate } from "./gate.ts";
import { createHederaUsdcTransfers } from "./hederaTransfers.ts";
import { SettlingPaymentGate } from "./payments.ts";
import { DailySpend, PlanBuyer } from "./plan.ts";
import { RecipientBook, Splitter } from "./split.ts";
import { FileWorker } from "./worker.ts";

const Address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

export const SkillEnvSchema = z.object({
  SKILL_GATE_CONFIG: z.string().min(2).max(16_384),
  SKILL_MANIFEST_B64: z.string().min(4).max(87_384),
  SKILL_REGISTRY: Address,
  GATEWAY_URL: z.url({ protocol: /^https?$/ }).optional(),
  SKILL_IN_DIR: z.string().default("/in"),
  SKILL_OUT_DIR: z.string().default("/out"),
  SKILL_CTL_DIR: z.string().default("/ctl"),
});
export type SkillEnv = z.infer<typeof SkillEnvSchema>;

export function readSkillEnv(env: Record<string, string | undefined> = process.env): { skillEnv: SkillEnv; skill: LoadedSkill } {
  const parsed = SkillEnvSchema.safeParse(env);
  if (!parsed.success) throw new Error(`bad environment: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
  let config: unknown;
  try {
    config = JSON.parse(parsed.data.SKILL_GATE_CONFIG);
  } catch {
    throw new Error("bad environment: SKILL_GATE_CONFIG is not JSON");
  }
  const skill = loadSkill(config, new Uint8Array(Buffer.from(parsed.data.SKILL_MANIFEST_B64, "base64")));
  if (skill.config.driver === "video-cut" && parsed.data.GATEWAY_URL === undefined) throw new Error("bad environment: GATEWAY_URL is needed for the plan purchase");
  return { skillEnv: parsed.data, skill };
}

/**
 * The most input bytes one sealed call can carry today: the kit caps the inner body at
 * `MAX_INNER_BODY_BYTES` (1 MB), and files travel in base64 inside a JSON envelope (4 KB kept for it).
 */
export const SEALED_INPUT_CEILING = Math.floor(((MAX_INNER_BODY_BYTES - 4096) * 3) / 4);

/** A warning when the manifest promises more input than one sealed call can carry (null when it fits). */
export function inputCeilingWarning(skill: LoadedSkill): { maxInputBytes: number; ceiling: number } | null {
  const max = skill.manifest.permissions.maxInputBytes;
  return max > SEALED_INPUT_CEILING ? { maxInputBytes: max, ceiling: SEALED_INPUT_CEILING } : null;
}

export type SkillMachine = { machine: Machine; gate: SkillGate; splitter: Splitter; reads: GateChainReads };

/** The skill machine with its real edges (dstack, Hedera, the relays, the facilitators, the gateway). */
export async function createSkillMachineFromEnv(env: MachineEnv, skillEnv: SkillEnv, skill: LoadedSkill, log: Logger): Promise<SkillMachine> {
  if (!env.ENCLAVE_REGISTRY) throw new Error("ENCLAVE_REGISTRY is not set: a skill machine is never admitted without it");
  const keys = await createMachineKeys();
  if (env.TEE === "mock") log.warn("machine.tee.mock", { reason: "no TEE: this machine can never be admitted" });
  const attester = env.TEE === "mock" ? createMockAttester({ dstackVersion: "mock" }) : createDstackAttester(env.DSTACK_ENDPOINT ? { endpoint: env.DSTACK_ENDPOINT } : {});
  const relays = serverRelays(env.HEDERA_JSON_RPC_BACKUP_URL ?? null);
  relays[0] = { url: env.HEDERA_JSON_RPC_URL, label: "primary" };
  const rpcUrls = relays.map((r) => (typeof r === "string" ? r : r.url));
  const rpc = createJsonRpcClient({ relays });
  const mirror = createMirrorNodeClient({ baseUrl: env.MIRROR_NODE_URL });
  let machine: Machine | null = null;
  const payments = new SettlingPaymentGate({ facilitators: facilitatorsFromUrls(env.FACILITATOR_URLS), payTo: () => machine?.payTo ?? null, log });
  const role = `skill:${skill.manifest.name}`;
  const publicUrl = env.PUBLIC_URL?.replace(/\/+$/, "");
  const config: MachineConfig = {
    role,
    skillVersion: skill.manifest.version,
    imageVersion: env.IMAGE_VERSION,
    publicUrl: publicUrl ?? null,
    enclaveRegistry: env.ENCLAVE_REGISTRY,
    operator: env.MACHINE_OPERATOR ?? null,
    identity: {
      name: `${skill.manifest.name} (sealed skill)`,
      description: `${skill.manifest.summary} Runs in a sealed machine verified on Hedera; its worker has no network access.`,
      services: publicUrl ? [{ name: "x402-sealed", endpoint: `${publicUrl}/sealed/v1` }, { name: "tee-attestation", endpoint: `${publicUrl}/attestation` }] : [],
    },
    // one call in flight per payer (spec S5 § 3)
    maxInFlightPerPayer: 1,
    requestTimeoutMs: skill.config.requestTimeoutMs,
  };
  machine = await Machine.create(config, {
    keys,
    attester,
    hedera: createHederaOps({ keys, mirrorBaseUrl: env.MIRROR_NODE_URL }),
    admission: createAdmissionReader({ rpc, enclaveRegistry: env.ENCLAVE_REGISTRY }),
    erc8004: createErc8004Ops({ keys, rpcUrls }),
    registry: createRegistryOperatorOps({ keys, rpcUrls, enclaveRegistry: env.ENCLAVE_REGISTRY }),
    payments,
    payers: createPayerDirectory({ mirror }),
    log,
  });
  const reads = createGateChainReads({ rpcUrls, mirrorUrl: env.MIRROR_NODE_URL, skillRegistry: skillEnv.SKILL_REGISTRY, enclaveRegistry: env.ENCLAVE_REGISTRY, identityRegistry: HEDERA_TESTNET_EXTERNAL.erc8004.identity });
  const m = machine;
  const splitter = new Splitter({
    transfers: createHederaUsdcTransfers({ keys, mirrorBaseUrl: env.MIRROR_NODE_URL }),
    recipients: new RecipientBook({ reads, machineAddress: keys.address }),
    ledger: m.ledger,
    account: () => m.state.account,
    base: skill.config.split.base,
    log,
  });
  let planBuyer: PlanBuyer | null = null;
  if (skill.config.plan && skillEnv.GATEWAY_URL) {
    let scheme: ExactHederaScheme | null = null;
    planBuyer = new PlanBuyer({
      gatewayUrl: skillEnv.GATEWAY_URL,
      reads,
      scheme: () => {
        const account = m.state.account;
        if (account === null) throw new Error("the machine's account is not funded yet");
        scheme ??= new ExactHederaScheme(createClientHederaSigner(account, PrivateKey.fromBytesECDSA(keys.privateKeyBytesForHederaSdk()), { network: "hedera:testnet" }));
        return scheme;
      },
      machineAddress: keys.address,
      price: skill.config.plan.price,
      daily: new DailySpend(skill.config.plan.dailyCap),
      log,
    });
  }
  const worker = new FileWorker({ inDir: skillEnv.SKILL_IN_DIR, outDir: skillEnv.SKILL_OUT_DIR, ctlDir: skillEnv.SKILL_CTL_DIR, timeoutMs: skill.config.worker.timeoutMs });
  const ceiling = inputCeilingWarning(skill);
  // inputs above the kit's sealed body limit get an outer 413 (chunked upload: journal, still open)
  if (ceiling) log.warn("skill.inputs.over.sealed.limit", ceiling);
  const driver = await loadDriver(skill.config.driver);
  const gate = new SkillGate({ machine: m, driver, payments, skill, reads, worker, splitter, planBuyer, log });
  return { machine: m, gate, splitter, reads };
}
