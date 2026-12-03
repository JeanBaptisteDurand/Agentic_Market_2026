/**
 * The gate's entry point, in its sealed machine (`node enclave/skill-base/src/main.ts`): the kit's
 * environment (`readMachineEnv`) plus the skill's (`readSkillEnv`, see `runtime.ts`).
 */
import { CostMeter, createLogger, readMachineEnv, scheduleCostLines, serveMachine } from "@am/enclave-kit";
import { createSkillMachineFromEnv, readSkillEnv } from "./runtime.ts";

async function main(): Promise<void> {
  const env = readMachineEnv();
  const { skillEnv, skill } = readSkillEnv();
  const log = createLogger({ base: { role: `skill:${skill.manifest.name}` } });
  const { machine, gate } = await createSkillMachineFromEnv(env, skillEnv, skill, log);
  // the VM's declared daily cost, one off-chain line per day (spec S5 § 5)
  scheduleCostLines({ ledger: machine.ledger, meter: new CostMeter(), fixed: [{ vendor: "phala", microUsdPerDay: env.VM_COST_MICRO_USD_PER_DAY }] });
  serveMachine(machine, env.PORT, log);
  void gate.refresh();
  setInterval(() => void gate.refresh(), 5 * 60_000).unref();
  await machine.start();
}

main().catch((error: unknown) => {
  // the reason only: never an environment value
  process.stderr.write(`skill gate stopped: ${error instanceof Error ? error.message : "unknown error"}\n`);
  process.exit(1);
});
