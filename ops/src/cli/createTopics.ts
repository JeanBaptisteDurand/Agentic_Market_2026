/**
 * `node ops/scripts/create-topics.ts [--dry-run] [--only machines,skills,verify] [--deployments <file>] [--dotenv .env]`
 *
 * Creates the platform's HCS topics and writes their ids in `topics` of the deployments file
 * (nothing else in it changes); a topic already there is kept. Then checks each one on the mirror
 * node. `--dry-run` prints the plan and sends nothing (no key needed to read it).
 *
 * Settings: `PLATFORM_ACCOUNT_ID`, `PLATFORM_PRIVATE_KEY` (pays; admin key of all three; submit key
 * of `machines` and `skills`), the machine verifier for `machines` (`MACHINE_VERIFIER_PUBLIC_KEY`,
 * else derived from `VERIFIER_KEY`; optional), the skill verifier for `verify`
 * (`SKILL_VERIFIER_PUBLIC_KEY`, else derived from `VERIFIER_PRIVATE_KEY`), `MIRROR_NODE_URL`.
 * Exit: 0 done (or a complete plan), 1 blocked or a check failed, 2 bad usage.
 */
import { parseArgs } from "node:util";
import { hashscanTransactionUrl } from "@am/sdk";
import { TOPIC_NAMES, defaultDeploymentsFile, readDeployments, writeTopicIds, type TopicName } from "../deploymentsFile.ts";
import { Redactor, assertNetwork, loadEnv, mirrorNodeUrl, redactingPrinter, type Env } from "../env.ts";
import { hieroTopicCreator, mirrorTopicReader, networkClient } from "../hiero.ts";
import { assertLocalNetworkLive, type LocalLiveDeps } from "../localLive.ts";
import { localRehearsal } from "../localRehearsal.ts";
import { readPrivateKey, readPublicKey, requireAccountId, requirePrivateKey } from "../keys.ts";
import { describeTopicPlan, planTopics, runTopics, type TopicCreator, type TopicReader } from "../topics.ts";

export type CliIo = { env?: Env; out?: (text: string) => void; err?: (text: string) => void };
export type CreateTopicsDeps = {
  creator?: (env: Env) => { creator: TopicCreator; close(): void };
  reader?: TopicReader;
  checkOptions?: { attempts?: number; delayMs?: number };
  /** The live check of the local mode (relay chain id 298, mirror node): its network edges. */
  local?: LocalLiveDeps;
};

export async function createTopicsCli(argv: string[], io: CliIo = {}, deps: CreateTopicsDeps = {}): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      options: {
        "dry-run": { type: "boolean", default: false },
        only: { type: "string" },
        deployments: { type: "string" },
        "dotenv": { type: "string" },
      },
    }));
  } catch {
    (io.err ?? ((t) => process.stderr.write(t)))("usage: create-topics [--dry-run] [--only machines,skills,verify] [--deployments <file>] [--dotenv <file>]\n");
    return 2;
  }
  const { env } = loadEnv({ envFile: values["dotenv"], ...(io.env ? { shell: io.env } : {}) });
  const print = redactingPrinter(new Redactor(env), io.out, io.err);
  try {
    const only = values.only ? values.only.split(",").map((s) => s.trim()) : [];
    const unknown = only.filter((n) => !TOPIC_NAMES.includes(n as TopicName));
    if (unknown.length) {
      print.error(`unknown topic: ${unknown.join(", ")} (machines, skills, verify)`);
      return 2;
    }
    const local = localRehearsal(env) !== null;
    const path = values.deployments ?? defaultDeploymentsFile(env);
    const { raw, deployments } = readDeployments(path, env);
    assertNetwork(env, raw);
    const keys = {
      platform: (() => {
        const k = readPrivateKey(env, "PLATFORM_PRIVATE_KEY");
        return k ? { label: "platform", source: k.name, publicKey: k.publicKey } : null;
      })(),
      machineVerifier: readPublicKey(env, "machine verifier", "MACHINE_VERIFIER_PUBLIC_KEY", "VERIFIER_KEY"),
      skillVerifier: readPublicKey(env, "skill verifier", "SKILL_VERIFIER_PUBLIC_KEY", "VERIFIER_PRIVATE_KEY"),
    };
    const plan = planTopics(deployments, keys, { only: only as TopicName[] });
    print.line(`${local ? "LOCAL Hedera network (rehearsal)" : "Hedera testnet"}, deployments file ${path}`);
    for (const line of describeTopicPlan(plan)) print.line(line);
    if (plan.items.find((i) => i.name === "machines" && i.action === "create") && !keys.machineVerifier) {
      print.line("  note: no machine verifier key: only the platform key can write machine proofs (route C needs MACHINES_TOPIC_KEY = the platform key)");
    }
    if (values["dry-run"]) {
      print.line(plan.ok ? "dry run: nothing sent; the plan is complete" : "dry run: nothing sent; the plan is INCOMPLETE (see missing)");
      return plan.ok ? 0 : 1;
    }
    if (!plan.ok) {
      print.error("refused: the plan is incomplete (run with --dry-run)");
      return 1;
    }
    if (local) {
      // localhost addresses are not enough (a port forward): the relay must answer 298 and the
      // mirror node must list the local node, before any key signs anything
      await assertLocalNetworkLive(env, deps.local);
      print.line("  local network checked: the relay answers chain id 298, the mirror node lists the local node");
    }
    const made = deps.creator
      ? deps.creator(env)
      : (() => {
          const client = networkClient(env, requireAccountId(env, "PLATFORM_ACCOUNT_ID"), requirePrivateKey(env, "PLATFORM_PRIVATE_KEY"));
          return { creator: hieroTopicCreator(client), close: () => client.close() };
        })();
    try {
      const result = await runTopics(plan, {
        creator: made.creator,
        reader: deps.reader ?? mirrorTopicReader(mirrorNodeUrl(env)),
        record: (name, id) => writeTopicIds(path, { [name]: id }, env),
        onStep: (text) => print.line(text),
        ...(deps.checkOptions ? { checkOptions: deps.checkOptions } : {}),
      });
      for (const c of result.created) print.line(`  ${c.name}: ${hashscanTransactionUrl(c.txId)}`);
      const ok = result.checks.every((c) => c.ok);
      print.line(ok ? `done: ${path} has the topics; commit it` : "a check FAILED: see above");
      return ok ? 0 : 1;
    } finally {
      made.close();
    }
  } catch (error) {
    print.error(`create-topics: ${error instanceof Error ? error.message : "failed"}`);
    return 1;
  }
}
