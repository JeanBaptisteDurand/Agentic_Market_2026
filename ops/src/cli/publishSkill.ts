/**
 * `node ops/scripts/publish-skill.ts <skill dir | manifest.json> (--report <verifier report> | --image-id 0x…) [--dry-run] [--offline] [--no-register]`
 * `node ops/scripts/publish-skill.ts <skill dir | manifest.json> --image-id 0x… --publish-tx <id>`
 * `node ops/scripts/publish-skill.ts <skill dir | manifest.json> --update [--uid <n>] [--status-tx <id>] [--t-id 0.0.x]`
 *
 * Publishes one sealed skill on `SkillRegistry` (the creator's key) from its manifest's exact bytes,
 * then posts the HCS-2 `register` message on the `skills` topic (the platform's key). After the
 * verifier set the status, `--update` posts the HCS-2 `update` with the status read on chain.
 * Every check runs before any fee; `--dry-run` sends nothing (and needs no key); `--offline` also
 * skips the chain reads.
 *
 * Two machines, two keys (an outside creator, `docs/creators.md`):
 * - `--no-register` is the creator's run: it stops cleanly after `SkillRegistry.publish` and
 *   prints the exact `--publish-tx` command for the team. It never posts on HCS, never asks for
 *   the platform's settings and never reads `PLATFORM_PRIVATE_KEY`, and the `skills` and `verify`
 *   topics need not be in the deployments file.
 * - `--publish-tx <id>` is the team's run: the version is already on `SkillRegistry`; the script
 *   checks it against the manifest (the creator is the manifest's) and posts only the `register`
 *   message. It needs no creator key.
 *
 * Settings: `SKILL_CREATOR_ACCOUNT_ID`, `SKILL_CREATOR_PRIVATE_KEY` (publish), `PLATFORM_ACCOUNT_ID`,
 * `PLATFORM_PRIVATE_KEY` (the `skills` topic), `HEDERA_JSON_RPC_URL`, `HEDERA_JSON_RPC_BACKUP_URL`,
 * `MIRROR_NODE_URL`. Exit: 0 done, 1 refused or failed, 2 bad usage.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { HEDERA_TESTNET, SkillsTopicMessageSchema, VerifyReportMessageSchema, createJsonRpcClient, createMirrorNodeClient, decodeHcsMessage, hashscanTopicUrl, hashscanTransactionUrl, toDashTransactionId, type RelayEndpoint } from "@am/sdk";
import { decodeFunctionResult, encodeFunctionData, type Hex } from "viem";
import { defaultDeploymentsFile, readDeployments } from "../deploymentsFile.ts";
import { Redactor, assertNetwork, assertNetworkChainId, loadEnv, mirrorNodeUrl, redactingPrinter, setting, type Env, type Printer } from "../env.ts";
import { executeContract, networkClient, submitTopicMessage } from "../hiero.ts";
import { assertLocalNetworkLive, type LocalLiveDeps } from "../localLive.ts";
import { localRehearsal } from "../localRehearsal.ts";
import { readAccountId, readPrivateKey, requireAccountId, requirePrivateKey } from "../keys.ts";
import {
  SKILL_REGISTRY_ABI,
  checkPublished,
  decodeGet,
  getCallData,
  planPublication,
  publicationFromChain,
  publishTargets,
  registerMessage,
  updateMessage,
  type OnChainSkill,
} from "../skills.ts";
import type { CliIo } from "./createTopics.ts";

/** Chain reads (JSON-RPC `eth_call` on SkillRegistry). */
export interface SkillReads {
  chainId(): Promise<number>;
  get(id: string, version: string): Promise<OnChainSkill>;
  creatorOf(id: string): Promise<string>;
  verifier(): Promise<string>;
  /** The account's `evm_address` on the mirror node (its EVM alias, else its long-zero address), lowercase; null when not found. */
  accountEvmAddress(accountId: string): Promise<string | null>;
}

export interface SkillWriter {
  publish(data: Hex): Promise<{ txId: string }>;
  submit(topicId: string, bytes: Uint8Array): Promise<{ txId: string; sequenceNumber: number }>;
  close(): void;
}

/** Whole messages of a topic, oldest first (the mirror node). */
export type TopicMessages = (topicId: string) => Promise<Array<{ sequenceNumber: number; bytes: Uint8Array }>>;

export type PublishSkillDeps = {
  reads?: (env: Env, skillRegistry: string) => SkillReads;
  writer?: (env: Env) => SkillWriter;
  topicMessages?: (env: Env) => TopicMessages;
  /**
   * How long the check after the publish waits for the relay to see it: the transaction's receipt
   * comes from the consensus node, the relay's `eth_call` reads the mirror node, a few seconds behind.
   */
  readBack?: { attempts: number; delayMs: number };
  /** The live check of the local mode (relay chain id 298, mirror node): its network edges. */
  local?: LocalLiveDeps;
};

/** The version as the relay sees it, read again while the relay still answers `none` (its lag behind consensus). */
async function readPublished(reads: SkillReads, id: string, version: string, retry: { attempts: number; delayMs: number }): Promise<OnChainSkill> {
  let onChain = await reads.get(id, version);
  for (let i = 1; i < retry.attempts && onChain.status === "none"; i++) {
    await new Promise((r) => setTimeout(r, retry.delayMs));
    onChain = await reads.get(id, version);
  }
  return onChain;
}

const USAGE = "usage: publish-skill <skill dir | manifest.json> (--report <file> | --image-id 0x...) [--dry-run] [--offline] [--no-register | --publish-tx <id>] [--deployments <file>] [--dotenv <file>]\n       publish-skill <skill dir | manifest.json> --update [--uid <n>] [--status-tx <id>] [--t-id 0.0.x]";

function relaysOf(env: Env): RelayEndpoint[] {
  // the guarded local mode: the local relay only, never a remote fallback
  const local = localRehearsal(env);
  if (local !== null) return [{ url: local.jsonRpcUrl, label: "local relay" }];
  const relays: RelayEndpoint[] = [{ url: setting(env, "HEDERA_JSON_RPC_URL") ?? HEDERA_TESTNET.hashioUrl, label: "primary relay" }];
  const backup = setting(env, "HEDERA_JSON_RPC_BACKUP_URL");
  if (backup) relays.push({ url: backup, label: "backup relay" });
  relays.push({ url: setting(env, "HEDERA_JSON_RPC_LAST_RESORT_URL") ?? HEDERA_TESTNET.thirdwebUrl, label: "last-resort relay" });
  return relays;
}

export function jsonRpcSkillReads(env: Env, skillRegistry: string): SkillReads {
  const rpc = createJsonRpcClient({ relays: relaysOf(env) });
  const call = async (functionName: string, args: readonly unknown[]): Promise<unknown> => {
    const data = encodeFunctionData({ abi: SKILL_REGISTRY_ABI, functionName, args } as Parameters<typeof encodeFunctionData>[0]);
    const result = await rpc.ethCall({ to: skillRegistry, data });
    return decodeFunctionResult({ abi: SKILL_REGISTRY_ABI, functionName, data: result } as Parameters<typeof decodeFunctionResult>[0]);
  };
  const mirror = createMirrorNodeClient({ baseUrl: mirrorNodeUrl(env) });
  return {
    chainId: () => rpc.chainId(),
    accountEvmAddress: async (accountId) => {
      const json = (await mirror.getJson(`/api/v1/accounts/${accountId}?transactions=false`)) as { evm_address?: unknown } | null;
      return json && typeof json.evm_address === "string" ? json.evm_address.toLowerCase() : null;
    },
    get: async (id, version) => decodeGet(await rpc.ethCall({ to: skillRegistry, data: getCallData(id, version) })),
    creatorOf: async (id) => String(await call("creatorOf", [await call("keyOf", [id])])).toLowerCase(),
    verifier: async () => String(await call("verifier", [])).toLowerCase(),
  };
}

/** The creator's writer (`--no-register`): it can only publish; any HCS post is refused before a platform key is read. */
function creatorOnly(writer: SkillWriter): SkillWriter {
  return {
    publish: (data) => writer.publish(data),
    submit: () => Promise.reject(new Error("creator-only run (--no-register): the register message is the team's step")),
    close: () => writer.close(),
  };
}

function hieroSkillWriter(env: Env, contractId: string, gas: number): SkillWriter {
  let creator: ReturnType<typeof networkClient> | null = null;
  let platform: ReturnType<typeof networkClient> | null = null;
  return {
    publish: (data) => {
      creator ??= networkClient(env, requireAccountId(env, "SKILL_CREATOR_ACCOUNT_ID"), requirePrivateKey(env, "SKILL_CREATOR_PRIVATE_KEY"));
      return executeContract(creator, contractId, data, gas);
    },
    submit: (topicId, bytes) => {
      platform ??= networkClient(env, requireAccountId(env, "PLATFORM_ACCOUNT_ID"), requirePrivateKey(env, "PLATFORM_PRIVATE_KEY"));
      return submitTopicMessage(platform, topicId, bytes);
    },
    close: () => {
      creator?.close();
      platform?.close();
    },
  };
}

function mirrorTopicMessages(env: Env): TopicMessages {
  const mirror = createMirrorNodeClient({ baseUrl: mirrorNodeUrl(env) });
  return async (topicId) => {
    const out: Array<{ sequenceNumber: number; bytes: Uint8Array }> = [];
    let after: string | undefined;
    for (let page = 0; page < 20; page++) {
      const r = await mirror.readTopic(topicId, { ...(after ? { afterTimestamp: after } : {}), limit: 100 });
      for (const m of r.messages) if (!out.some((o) => o.sequenceNumber === m.sequenceNumber)) out.push({ sequenceNumber: m.sequenceNumber, bytes: m.bytes });
      if (!r.resumeAfter || r.resumeAfter === after || r.messages.length === 0) break;
      after = r.resumeAfter;
    }
    return out.sort((a, b) => a.sequenceNumber - b.sequenceNumber);
  };
}

function readManifest(target: string): { path: string; bytes: Uint8Array } {
  const path = existsSync(target) && statSync(target).isDirectory() ? join(target, "manifest.json") : target;
  if (!existsSync(path)) throw new Error(`no manifest at ${path}`);
  // the exact bytes: never re-serialized (their keccak256 is the on-chain manifest hash, I5)
  return { path, bytes: new Uint8Array(readFileSync(path)) };
}

export async function publishSkillCli(argv: string[], io: CliIo = {}, deps: PublishSkillDeps = {}): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: true,
      options: {
        report: { type: "string" },
        "image-id": { type: "string" },
        "dry-run": { type: "boolean", default: false },
        offline: { type: "boolean", default: false },
        update: { type: "boolean", default: false },
        uid: { type: "string" },
        "status-tx": { type: "string" },
        "publish-tx": { type: "string" },
        "no-register": { type: "boolean", default: false },
        "t-id": { type: "string" },
        gas: { type: "string", default: "800000" },
        deployments: { type: "string" },
        "dotenv": { type: "string" },
      },
    });
  } catch {
    (io.err ?? ((t) => process.stderr.write(t)))(`${USAGE}\n`);
    return 2;
  }
  const { values, positionals } = parsed;
  const creatorOnlyConflict = values["no-register"] && (values.update || values["publish-tx"] !== undefined);
  if (positionals.length !== 1 || creatorOnlyConflict) {
    (io.err ?? ((t) => process.stderr.write(t)))(`${USAGE}\n`);
    return 2;
  }
  const { env } = loadEnv({ envFile: values["dotenv"], ...(io.env ? { shell: io.env } : {}) });
  const print = redactingPrinter(new Redactor(env), io.out, io.err);
  try {
    assertNetwork(env);
    const deploymentsPath = values.deployments ?? defaultDeploymentsFile(env);
    const { raw, deployments } = readDeployments(deploymentsPath, env);
    assertNetwork(env, raw);
    if (localRehearsal(env) !== null && !values.offline) {
      // localhost addresses are not enough (a port forward): the relay must answer 298 and the
      // mirror node must list the local node, before any key signs anything
      await assertLocalNetworkLive(env, deps.local);
    }
    const targets = publishTargets(deployments);
    const manifest = readManifest(positionals[0] as string);
    print.line(`${localRehearsal(env) !== null ? "LOCAL Hedera network (rehearsal)" : "Hedera testnet"}, manifest ${manifest.path}, deployments file ${deploymentsPath}`);
    const reads = targets.skillRegistry && !values.offline ? (deps.reads ?? jsonRpcSkillReads)(env, targets.skillRegistry.address) : null;
    if (reads) assertNetworkChainId(env, await reads.chainId());
    if (values.update) return await runUpdate({ values, env, print, deps, targets, manifestBytes: manifest.bytes, reads });
    return await runPublish({ values, env, print, deps, targets, manifestBytes: manifest.bytes, reads });
  } catch (error) {
    print.error(`publish-skill: ${error instanceof Error ? error.message : "failed"}`);
    return 1;
  }
}

type RunContext = {
  values: { report?: string | undefined; "image-id"?: string | undefined; "dry-run"?: boolean | undefined; offline?: boolean | undefined; uid?: string | undefined; "status-tx"?: string | undefined; "publish-tx"?: string | undefined; "no-register"?: boolean | undefined; "t-id"?: string | undefined; gas?: string | undefined };
  env: Env;
  print: Printer;
  deps: PublishSkillDeps;
  targets: ReturnType<typeof publishTargets>;
  manifestBytes: Uint8Array;
  reads: SkillReads | null;
};

/** Quotes one shell argument when it needs it (paths with spaces). */
const shellArg = (arg: string): string => (/^[A-Za-z0-9_./:@=+-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, "'\\''")}'`);

/**
 * The command the team runs, with the platform's settings, to post the register message of a
 * published version. It holds no path of the creator's machine: the manifest is a placeholder the
 * team fills with where they saved the manifest the creator sent (the run checks its keccak256
 * against `SkillRegistry`, I5), and the team's own default deployments file is used.
 */
export function teamRegisterCommand(input: { skillId: string; imageId: string; publishTx: string }): string {
  const manifest = `<path to the manifest.json of ${input.skillId}>`;
  return ["node", "ops/scripts/publish-skill.ts", `'${manifest}'`, ...["--image-id", input.imageId, "--publish-tx", input.publishTx].map(shellArg)].join(" ");
}

function printChecks(print: Printer, checks: Array<{ name: string; ok: boolean; detail: string }>): void {
  for (const c of checks) print.line(`  ${c.ok ? "ok  " : "FAIL"} ${c.name}: ${c.detail}`);
}

async function runPublish(ctx: RunContext): Promise<number> {
  const { values, env, print, targets } = ctx;
  const noRegister = values["no-register"] === true;
  const resume = values["publish-tx"] !== undefined;
  let report: unknown;
  if (values.report) {
    try {
      report = JSON.parse(readFileSync(values.report, "utf8"));
    } catch {
      print.error(`publish-skill: cannot read the report ${values.report}`);
      return 1;
    }
  }
  const key = readPrivateKey(env, "SKILL_CREATOR_PRIVATE_KEY");
  const signer = key ? { evmAddress: key.evmAddress, accountId: readAccountId(env, "SKILL_CREATOR_ACCOUNT_ID") } : null;
  const plan = planPublication({ manifestBytes: ctx.manifestBytes, imageId: values["image-id"], report, signer });
  const checks = [...plan.checks];
  // the creator's run never posts on HCS: the topics are the team's business
  for (const m of targets.missing) if (!(noRegister && m.startsWith("topics."))) checks.push({ name: "deployments", ok: false, detail: `missing ${m}` });
  // the team's --publish-tx run only posts the register message: the creator's key is not needed
  if (!signer && !values["dry-run"] && !resume) checks.push({ name: "creator key", ok: false, detail: "SKILL_CREATOR_PRIVATE_KEY is not set" });
  if (noRegister) print.line("  info creator-only run (--no-register): publish only; the team posts the register message");

  let alreadyPublished = false;
  const p = plan.publication;
  if (ctx.reads && p) {
    const onChain = await ctx.reads.get(p.id, p.version);
    if (onChain.status === "none") checks.push({ name: "not published yet", ok: !resume, detail: resume ? `${p.id} ${p.version} is not on SkillRegistry: --publish-tx needs the creator's publish first` : `${p.id} ${p.version} is not on SkillRegistry` });
    else {
      const same = checkPublished({ ...onChain, status: "pending" }, p, onChain.creator).ok;
      alreadyPublished = true;
      const resume = same && values["publish-tx"] !== undefined;
      checks.push({ name: "not published yet", ok: resume, detail: resume ? "already published with the same fields: only the register message is posted" : `already on SkillRegistry (${onChain.status}); a new version needs a new version number${same ? " (or give --publish-tx to post its register message)" : ""}` });
    }
    const owner = await ctx.reads.creatorOf(p.id);
    const expectedCreator = signer?.evmAddress ?? plan.manifest?.creator.address.toLowerCase() ?? null;
    const ownerOk = owner === `0x${"0".repeat(40)}` || owner === expectedCreator;
    checks.push({ name: "skill id", ok: ownerOk, detail: ownerOk ? "free, or already this creator's" : "the id belongs to another creator on SkillRegistry (the platform can give it back: setCreator)" });
    if (signer?.accountId) {
      // SkillRegistry stores msg.sender: the account's EVM alias, or its long-zero address when it has none
      const evm = await ctx.reads.accountEvmAddress(signer.accountId);
      const evmOk = evm === signer.evmAddress;
      checks.push({ name: "creator account", ok: evmOk, detail: evmOk ? "SKILL_CREATOR_ACCOUNT_ID's EVM address is SKILL_CREATOR_PRIVATE_KEY's" : evm === null ? "SKILL_CREATOR_ACCOUNT_ID was not found on the mirror node" : "SKILL_CREATOR_ACCOUNT_ID's EVM address is not SKILL_CREATOR_PRIVATE_KEY's (no EVM alias: SkillRegistry would record its long-zero address; create the account with an EVM alias)" });
    }
    const verifier = await ctx.reads.verifier();
    print.line(`  info SkillRegistry.verifier: ${verifier === `0x${"0".repeat(40)}` ? "not set yet (setVerifier, platform): the status cannot be set" : "set"}`);
  } else if (values.offline) print.line("  info offline: the chain was not read");

  print.line(`${p ? `${p.id} ${p.version}: ` : ""}publish plan`);
  if (p) {
    print.line(`  manifestHash ${p.manifestHash}`);
    print.line(`  packageHash  ${p.packageHash}`);
    print.line(`  imageId      ${p.imageId}`);
    print.line(`  price        ${p.price} micro-USDC; split creator ${p.creatorBps} / operator ${p.operatorBps} / platform ${p.platformBps} bp`);
  }
  printChecks(print, checks);
  const ok = checks.every((c) => c.ok);
  if (values["dry-run"]) {
    print.line(ok ? "dry run: nothing sent; ready to publish" : "dry run: nothing sent; REFUSED (see FAIL)");
    if (ok && noRegister && p) print.line(`after the publish, the team will run: ${teamRegisterCommand({ skillId: p.id, imageId: p.imageId, publishTx: "<publish transaction id>" })}`);
    return ok ? 0 : 1;
  }
  // SkillRegistry records msg.sender: the creator's key when it publishes here, the manifest's creator when the team resumes
  const creator = signer?.evmAddress ?? (resume ? (plan.manifest?.creator.address.toLowerCase() ?? null) : null);
  const topicsReady = noRegister || (targets.skillsTopic !== null && targets.verifyTopic !== null);
  if (!ok || !p || !plan.data || !creator || !targets.skillRegistry || !topicsReady) {
    print.error("refused: see FAIL above (nothing was sent)");
    return 1;
  }
  if (!ctx.reads) {
    print.error("refused: the chain must be read before publishing (drop --offline)");
    return 1;
  }
  const anyWriter = (ctx.deps.writer ?? ((e: Env) => hieroSkillWriter(e, targets.skillRegistry!.contractId, Number(values.gas))))(env);
  const writer = noRegister ? creatorOnly(anyWriter) : anyWriter;
  try {
    let txId: string;
    if (alreadyPublished) txId = toDashTransactionId(values["publish-tx"] as string);
    else {
      ({ txId } = await writer.publish(plan.data));
      print.line(`published: ${hashscanTransactionUrl(txId)}`);
    }
    const after = checkPublished(await readPublished(ctx.reads, p.id, p.version, ctx.deps.readBack ?? { attempts: 15, delayMs: 2000 }), p, creator);
    printChecks(print, [after]);
    if (!after.ok) return 1;
    if (noRegister) {
      print.line("creator-only run: done. The register message is the team's step (it needs the platform's settings, never yours).");
      print.line(`send the team your manifest.json (keccak256 ${p.manifestHash}) and this line; they run it from the repository root, with the path of that manifest in place of the first argument:`);
      print.line(`  ${teamRegisterCommand({ skillId: p.id, imageId: p.imageId, publishTx: txId })}`);
      return 0;
    }
    if (!targets.skillsTopic || !targets.verifyTopic) return 1;
    const tId = values["t-id"] ?? targets.verifyTopic;
    const posted = await writer.submit(targets.skillsTopic, registerMessage(p, creator, txId, tId));
    print.line(`register message: sequence ${posted.sequenceNumber} on ${hashscanTopicUrl(targets.skillsTopic)} (${hashscanTransactionUrl(posted.txId)})`);
    print.line(`next: the verifier sets the status (node services/verifier/src/cli.ts <skill dir> --machine-template <file> --out <dir>), then publish-skill ${"<skill dir>"} --update --uid ${posted.sequenceNumber}`);
    return 0;
  } finally {
    writer.close();
  }
}

async function runUpdate(ctx: RunContext): Promise<number> {
  const { values, env, print, targets } = ctx;
  let manifestName: string;
  let manifestVersion: string;
  try {
    const m = JSON.parse(new TextDecoder().decode(ctx.manifestBytes)) as { name?: unknown; version?: unknown };
    if (typeof m.name !== "string" || typeof m.version !== "string") throw new Error();
    manifestName = m.name;
    manifestVersion = m.version;
  } catch {
    print.error("publish-skill: the manifest has no readable name and version");
    return 1;
  }
  if (!targets.skillsTopic || !targets.verifyTopic || !ctx.reads) {
    print.error(`publish-skill: --update needs the chain and the topics (${[...targets.missing, ...(ctx.reads ? [] : ["chain reads (drop --offline)"])].join(", ")})`);
    return 1;
  }
  const onChain = await ctx.reads.get(manifestName, manifestVersion);
  if (onChain.status === "none") {
    print.error(`publish-skill: ${manifestName} ${manifestVersion} is not on SkillRegistry`);
    return 1;
  }
  if (onChain.status === "pending") {
    print.line(`${manifestName} ${manifestVersion} is still pending: nothing to update (the verifier sets the status first)`);
    return values["dry-run"] ? 0 : 1;
  }
  const messages = values.uid && values["status-tx"] ? null : await (ctx.deps.topicMessages ?? mirrorTopicMessages)(env)(targets.skillsTopic);
  let uid = values.uid ? Number(values.uid) : null;
  if (uid === null) {
    for (const m of messages ?? []) {
      const d = decodeHcsMessage(SkillsTopicMessageSchema, m.bytes);
      if (d.ok && d.message.op === "register" && d.message.skill.id === manifestName && d.message.skill.version === manifestVersion) uid = m.sequenceNumber;
    }
  }
  let statusTx = values["status-tx"] ?? null;
  if (statusTx === null) {
    const verifyMessages = await (ctx.deps.topicMessages ?? mirrorTopicMessages)(env)(targets.verifyTopic);
    for (const m of verifyMessages) {
      const d = decodeHcsMessage(VerifyReportMessageSchema, m.bytes);
      if (d.ok && d.message.skill === manifestName && d.message.version === manifestVersion && d.message.reportHash.toLowerCase() === onChain.reportHash) statusTx = d.message.setStatusTxId;
    }
  }
  const missing = [...(uid === null || !Number.isInteger(uid) || uid < 1 ? ["the register message (--uid)"] : []), ...(statusTx === null ? ["the setStatus transaction (--status-tx)"] : [])];
  if (missing.length) {
    print.error(`publish-skill: not found: ${missing.join(", ")}`);
    return 1;
  }
  const p = publicationFromChain(manifestName, manifestVersion, onChain);
  const tId = values["t-id"] ?? targets.verifyTopic;
  const bytes = updateMessage(uid as number, onChain, p, toDashTransactionId(statusTx as string), tId);
  print.line(`${manifestName} ${manifestVersion}: ${onChain.status} on SkillRegistry; update of register message ${uid}, status transaction ${hashscanTransactionUrl(statusTx as string)}`);
  if (values["dry-run"]) {
    print.line("dry run: nothing sent");
    return 0;
  }
  const writer = (ctx.deps.writer ?? ((e: Env) => hieroSkillWriter(e, targets.skillRegistry!.contractId, Number(values.gas))))(env);
  try {
    const posted = await writer.submit(targets.skillsTopic, bytes);
    print.line(`update message: sequence ${posted.sequenceNumber} on ${hashscanTopicUrl(targets.skillsTopic)} (${hashscanTransactionUrl(posted.txId)})`);
    return 0;
  } finally {
    writer.close();
  }
}
