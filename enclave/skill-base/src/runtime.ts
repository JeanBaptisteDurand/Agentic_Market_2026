/**
 * Running a skill machine for real: the kit's machine (`createMachineFromEnv`, its environment
 * `readMachineEnv`), with this skill's sealed body limit, then the gate on it. The gate's split
 * runs from the kit's post-settlement hook of its `/run` route.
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
 * An empty value means unset (the kit's `parseMachineEnv`): an empty `SKILL_REGISTRY`, gate config
 * or manifest is still missing and stops the machine.
 */
import { createMachineFromEnv, MAX_SEALED_BYTES, machineRpcUrls, parseMachineEnv, type Logger, type Machine, type MachineEnv, type RawEnv } from "@am/enclave-kit";
import { HEDERA_TESTNET_EXTERNAL } from "@am/sdk";
import { createClientHederaSigner, PrivateKey } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { z } from "zod";
import { createGateChainReads, type GateChainReads } from "./chain.ts";
import { loadSkill, type LoadedSkill } from "./config.ts";
import { loadDriver, SkillGate } from "./gate.ts";
import { createHederaUsdcTransfers } from "./hederaTransfers.ts";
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

export function readSkillEnv(env: RawEnv = process.env): { skillEnv: SkillEnv; skill: LoadedSkill } {
  const skillEnv = parseMachineEnv(SkillEnvSchema, env);
  let config: unknown;
  try {
    config = JSON.parse(skillEnv.SKILL_GATE_CONFIG);
  } catch {
    throw new Error("bad environment: SKILL_GATE_CONFIG is not JSON");
  }
  const skill = loadSkill(config, new Uint8Array(Buffer.from(skillEnv.SKILL_MANIFEST_B64, "base64")));
  if (skill.config.driver === "video-cut" && skillEnv.GATEWAY_URL === undefined) throw new Error("bad environment: GATEWAY_URL is needed for the plan purchase");
  return { skillEnv, skill };
}

export type SkillMachine = { machine: Machine; gate: SkillGate; splitter: Splitter; reads: GateChainReads };

/** The skill machine with its real edges (dstack, Hedera, the relays, the facilitators, the gateway). */
export async function createSkillMachineFromEnv(env: MachineEnv, skillEnv: SkillEnv, skill: LoadedSkill, log: Logger): Promise<SkillMachine> {
  if (!env.ENCLAVE_REGISTRY) throw new Error("ENCLAVE_REGISTRY is not set: a skill machine is never admitted without it");
  const role = `skill:${skill.manifest.name}`;
  const publicUrl = env.PUBLIC_URL?.replace(/\/+$/, "");
  const machine = await createMachineFromEnv(
    {
      role,
      skillVersion: skill.manifest.version,
      identity: {
        name: `${skill.manifest.name} (sealed skill)`,
        description: `${skill.manifest.summary} Runs in a sealed machine verified on Hedera; its worker has no network access.`,
        // `x402`: the prepaid credit of one call (src/credit.ts), which a long call is paid by
        services: publicUrl ? [{ name: "x402", endpoint: `${publicUrl}/v1/credits` }, { name: "x402-sealed", endpoint: `${publicUrl}/sealed/v1` }, { name: "tee-attestation", endpoint: `${publicUrl}/attestation` }] : [],
      },
      // one call in flight per payer (spec S5 § 3)
      maxInFlightPerPayer: 1,
      requestTimeoutMs: skill.config.requestTimeoutMs,
      // the manifest's inputs in one sealed call (video-cut: ≈ 42 MB); 1 MB for a small skill
      maxSealedBytes: skill.maxSealedBytes,
      // the call on the worker, those waiting for it, and two being read or refused: the memory bound
      // of a large limit (a 1 MB skill needs none); a slow sender is cut off by the kit's body pace
      ...(skill.maxSealedBytes > MAX_SEALED_BYTES ? { maxConcurrentSealed: skill.config.maxWaiting + 3 } : {}),
    },
    env,
    log,
  );
  const { keys } = machine;
  const rpcUrls = machineRpcUrls(env);
  const reads = createGateChainReads({ rpcUrls, mirrorUrl: env.MIRROR_NODE_URL, skillRegistry: skillEnv.SKILL_REGISTRY, enclaveRegistry: env.ENCLAVE_REGISTRY, identityRegistry: HEDERA_TESTNET_EXTERNAL.erc8004.identity });
  const m: Machine = machine;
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
  log.info("skill.sealed.limit", { bytes: skill.maxSealedBytes });
  const driver = await loadDriver(skill.config.driver);
  const gate = new SkillGate({ machine: m, driver, skill, reads, worker, splitter, planBuyer, log });
  return { machine: m, gate, splitter, reads };
}
