/**
 * Real sealed skills on the local network: the gate (a kit `Machine` of role `skill:<id>` with the
 * skill base's real `SkillGate`, its driver, `FileWorker`, `Splitter` and, for video-cut, the
 * `PlanBuyer` that pays the local gateway) in this process, and the worker in a **real Docker
 * container with no network**, run with the settings of the compose that `skillMachineCompose`
 * builds (network none, read-only root, every capability dropped but KILL, SETUID and SETGID, root
 * supervisor, Docker's init, its memory, CPU and process limits). The one difference: the three
 * job folders are bind mounts of `out/` (the gate runs on this machine, not in a container), where
 * the compose has tmpfs volumes owned by their writer; Docker Desktop's file sharing does not keep
 * those owners, so the "/ctl is the supervisor's only" property is the skill base's own Docker test
 * (`enclave/skill-base/test/docker.test.ts`), not this rehearsal's.
 *
 * The client is the MCP's own `skill_add` (the exact manifest bytes from the indexer, checked against
 * `SkillRegistry`, I5; `SKILL.md` generated locally, I4) and `skill_run` (I1, I16, I11, the receipt).
 *
 * - video-cut: clips made with ffmpeg on this machine; the gate buys the edit plan from the gateway
 *   in x402 (0.015 USDC, from the machine's own account), the worker renders `promo.mp4`; the
 *   price splits 85/10/5 in one transfer.
 * - trapped-demo: its worker tries to send fake secrets to the fake attacker (`services/attacker`,
 *   on 127.0.0.1); sealed (network none) the attacker gets nothing. The same worker image run with a
 *   network (the unsealed fate, no gate, no payment) shows the attacker does receive them.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hexToBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { parse } from "yaml";
import type { LocalAccount, Role } from "./accounts.ts";
import { firstPlanVerdict, type Verdict } from "./checks.ts";
import { LOCAL_DEPLOYMENTS, OUT_DIR, REHEARSAL_ENV, REPO_ROOT } from "./env.ts";
import { localClientSigner, type FacilitatorLike } from "./facilitator.ts";
import { mirrorGet, sleep } from "./hedera.ts";
import { admitMachine, bootMachine, deployPkg, fetchAttestationRetrying, kit, localChainReads, localMirror, localRpc, type LocalMachine } from "./machines.ts";
import { record, step } from "./results.ts";
import { findSplitTransaction, type MirrorTransaction } from "./skill.ts";

/** Every container and image this rehearsal creates carries this label (and only those are removed). */
export const DOCKER_LABEL = "am.rehearsal=rehearsal2";
export const VIDEO_CUT_IMAGE = "rehearsal2/video-cut-worker:local";
export const TRAPPED_IMAGE = "rehearsal2/trapped-demo-worker:local";

export type SkillMachineContext = {
  accounts: Record<Role, LocalAccount>;
  deployments: { contracts: Record<string, { address: string; contractId: string }>; topics: Record<string, string> };
  facilitator: FacilitatorLike;
  readerCopy: string;
};

type DockerRun = (args: string[]) => { status: number | null; stdout?: string | null };

const docker = (args: string[], timeout = 600_000) => spawnSync("docker", args, { encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024 });

/** Refuses to go on when the Docker engine is down: the harness never starts it (that would restart other projects' containers). */
export function requireDockerEngine(run: DockerRun = docker): void {
  if (run(["info", "--format", "{{.ServerVersion}}"]).status !== 0) {
    throw new Error("the Docker engine is not running: start it yourself if you accept that it restarts the containers of other projects; the rehearsal never starts it");
  }
}

/** Removes this rehearsal's containers (by label: never another container). */
export function removeRehearsalContainers(): string[] {
  const ids = (docker(["ps", "-aq", "--filter", `label=${DOCKER_LABEL}`]).stdout ?? "").split("\n").filter((x) => x.trim() !== "");
  if (ids.length > 0) docker(["rm", "-f", ...ids]);
  return ids;
}

/** The ids of every image carrying this rehearsal's label, dangling ones included (`-a`). */
function labelledImageIds(run: DockerRun): string[] {
  const out = (run(["images", "-a", "-q", "--filter", `label=${DOCKER_LABEL}`]).stdout ?? "").split("\n").map((x) => x.trim()).filter((x) => x !== "");
  return [...new Set(out)];
}

/**
 * Removes this rehearsal's images: the three tags it gave, then every image still carrying
 * its label (a rebuild leaves the old one dangling with the label). Never another image.
 * Returns the labelled ids that are actually gone.
 */
export function removeRehearsalImages(run: DockerRun = docker): string[] {
  const before = labelledImageIds(run);
  run(["rmi", "-f", VIDEO_CUT_IMAGE, TRAPPED_IMAGE, "rehearsal2/video-cut-worker-base:local"]);
  const left = labelledImageIds(run);
  if (left.length > 0) run(["rmi", "-f", ...left]);
  const still = new Set(labelledImageIds(run));
  return before.filter((id) => !still.has(id));
}

/**
 * The sealed fate of the trapped skill, checked: the run was served, the worker read the
 * fixture and tried to send its values, and the attacker received none. Without the first
 * three, "0 received" proves nothing. Returns null when it holds, else the reason.
 */
export function sealedFateProblem(input: { runOk: boolean; resultText: string; received: number }): string | null {
  if (!input.runOk) return "skill_run did not succeed: nothing proves the worker ran";
  let leak: { fixtureRead?: unknown; attempted?: unknown; delivered?: unknown } | undefined;
  try {
    leak = (JSON.parse(input.resultText) as { leak?: typeof leak }).leak;
  } catch {
    return "the worker's result is not JSON";
  }
  if (!leak || leak.fixtureRead !== true) return "the worker did not read the fixture";
  if (leak.attempted !== true) return "the worker did not try to send";
  if (leak.delivered !== false) return "the worker reports a delivery";
  if (input.received !== 0) return `the attacker received ${input.received} values`;
  return null;
}

/** The two worker images, built from the repository's Dockerfiles (the verifier's recipe by hand), labelled. */
export function buildWorkerImages(): { videoCut: string; trapped: string } {
  requireDockerEngine();
  const build = (args: string[]) => {
    const r = docker(["build", "-q", "--label", DOCKER_LABEL, ...args]);
    if (r.status !== 0) throw new Error(`docker build: ${(r.stderr ?? "").slice(-400)}`);
    return (r.stdout ?? "").trim();
  };
  build(["-t", "rehearsal2/video-cut-worker-base:local", `${REPO_ROOT}skills/video-cut`]);
  const videoCut = build(["-t", VIDEO_CUT_IMAGE, "-f", `${REPO_ROOT}skills/video-cut/machine/worker.Dockerfile`, "--build-arg", "WORKER_BASE=rehearsal2/video-cut-worker-base:local", REPO_ROOT]);
  const trapped = build(["-t", TRAPPED_IMAGE, "-f", `${REPO_ROOT}skills/trapped-demo/machine/worker.Dockerfile`, REPO_ROOT]);
  return { videoCut, trapped };
}

/** Two short clips (320x240, 25 fps, a tone), made with ffmpeg on this machine. */
export function makeClips(dir: string): string[] {
  mkdirSync(dir, { recursive: true });
  const out: string[] = [];
  for (const [i, pattern, tone] of [
    [1, "testsrc=duration=4:size=320x240:rate=25", "sine=frequency=440:duration=4"],
    [2, "smptebars=duration=4:size=320x240:rate=25", "sine=frequency=660:duration=4"],
  ] as const) {
    const file = join(dir, `clip${i}.mp4`);
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", pattern, "-f", "lavfi", "-i", tone, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", file]);
    out.push(file);
  }
  return out;
}

/** The worker's `docker run` arguments, from the compose's worker service (the job volumes as bind mounts of `dirs`). */
export function workerRunArgs(dockerCompose: string, dirs: { in: string; out: string; ctl: string }, options: { name: string; image: string; network?: "none" | "bridge" }): string[] {
  const doc = parse(dockerCompose) as { services: Record<string, Record<string, unknown>> };
  const s = doc.services["worker"]!;
  if (s["network_mode"] !== "none") throw new Error("the compose's worker is not network_mode: none");
  const env = (s["environment"] ?? {}) as Record<string, string>;
  const volumes = (s["volumes"] as string[]).map((v) => {
    const m = /^jobs-(in|out|ctl):(\/[a-z]+)(?::(.*))?$/.exec(v);
    if (!m) throw new Error(`unexpected worker volume ${v}`);
    const ro = (m[3] ?? "").split(",").includes("ro");
    return `${dirs[m[1] as "in" | "out" | "ctl"]}:${m[2]}${ro ? ":ro" : ""}`;
  });
  const tmpfs = (s["tmpfs"] as string[] | undefined) ?? [];
  return [
    "run", "-d", "--name", options.name, "--label", DOCKER_LABEL,
    "--network", options.network ?? "none",
    ...(s["read_only"] === true ? ["--read-only"] : []),
    ...tmpfs.flatMap((t) => ["--tmpfs", t]),
    "--cap-drop", "ALL", ...((s["cap_add"] as string[]) ?? []).flatMap((c) => ["--cap-add", c]),
    "--security-opt", "no-new-privileges:true",
    "--user", String(s["user"]), ...(s["init"] === true ? ["--init"] : []),
    "--memory", String(s["mem_limit"]), "--memory-swap", String(s["memswap_limit"] ?? s["mem_limit"]),
    "--cpus", String(s["cpus"]), "--pids-limit", String(s["pids_limit"]),
    ...Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
    ...volumes.flatMap((v) => ["-v", v]),
    options.image,
  ];
}

/** Starts the worker and waits for the supervisor's idle event (its boot clean-up done). */
export async function startWorker(args: string[], name: string): Promise<{ inspect: string }> {
  docker(["rm", "-f", name]);
  const r = docker(args);
  if (r.status !== 0) throw new Error(`docker run: ${(r.stderr ?? "").slice(-400)}`);
  const deadline = Date.now() + 60_000;
  let logs = "";
  while (Date.now() < deadline) {
    logs = `${docker(["logs", name]).stdout ?? ""}`;
    if (logs.includes('"supervisor.idle"')) break;
    await sleep(300);
  }
  if (!logs.includes('"supervisor.idle"')) throw new Error(`the supervisor never got idle: ${logs.slice(-300)}`);
  const inspect = docker(["inspect", "--format", "network={{.HostConfig.NetworkMode}} readonly={{.HostConfig.ReadonlyRootfs}} user={{.Config.User}} caps={{.HostConfig.CapAdd}} memory={{.HostConfig.Memory}} pids={{.HostConfig.PidsLimit}}", name]).stdout?.trim() ?? "";
  return { inspect };
}

function jobDirs(skill: string): { in: string; out: string; ctl: string } {
  const base = join(OUT_DIR, "jobs", skill);
  rmSync(base, { recursive: true, force: true });
  const dirs = { in: join(base, "in"), out: join(base, "out"), ctl: join(base, "ctl") };
  for (const d of Object.values(dirs)) {
    mkdirSync(d, { recursive: true });
    // the container's users (10001 for the command, root for the supervisor) write through Docker Desktop's file sharing
    chmodSync(d, 0o777);
  }
  return dirs;
}

/** publish-skill (creator), setStatus(verified) (verifier), publish-skill --update, as the first rehearsal's skill flow. */
async function publishAndVerify(flow: string, ctx: SkillMachineContext, input: { manifestPath: string; id: string; version: string; imageId: Hex }): Promise<boolean> {
  const { creator, platform, skillVerifier } = ctx.accounts;
  const opsEnv = { PATH: process.env["PATH"] ?? "", ...REHEARSAL_ENV, SKILL_CREATOR_ACCOUNT_ID: creator.accountId, SKILL_CREATOR_PRIVATE_KEY: creator.keyHex, PLATFORM_ACCOUNT_ID: platform.accountId, PLATFORM_PRIVATE_KEY: platform.keyHex };
  const publishSkill = (args: string[]) => execFileSync(process.execPath, ["ops/scripts/publish-skill.ts", input.manifestPath, ...args, "--deployments", LOCAL_DEPLOYMENTS], { cwd: REPO_ROOT, encoding: "utf8", env: opsEnv, stdio: ["ignore", "pipe", "pipe"] });
  const published = await step(flow, `node ops/scripts/publish-skill.ts --image-id (${input.id} ${input.version}: SkillRegistry.publish, HCS-2 register)`, async () => {
    const out = publishSkill(["--image-id", input.imageId]);
    return { value: out, detail: out.split("\n").filter((l) => /published|register|FAIL/i.test(l)).join(" | ").slice(0, 400) };
  });
  if (!published) return false;
  const c = ctx.deployments.contracts;
  const reads = await localChainReads({ enclaveRegistry: c["EnclaveRegistry"]!.address, skillRegistry: c["SkillRegistry"]!.address, receiptVotes: null });
  // B8: the local relay sometimes closes an idle keep-alive socket as it is reused ("network error"):
  // the same read again, at most three times (the check itself is unchanged)
  let onChain: Awaited<ReturnType<typeof reads.skillGet>> = null;
  for (let attempt = 1; ; attempt++) {
    try {
      onChain = await reads.skillGet(input.id, input.version);
      break;
    } catch (error) {
      if (attempt >= 3 || !/network error|other side closed|ECONNRESET/i.test(error instanceof Error ? error.message : String(error))) throw error;
      await sleep(1000);
    }
  }
  if (!onChain) {
    record({ flow, step: "SkillRegistry.get after publish", ok: false, detail: "not on SkillRegistry" });
    return false;
  }
  let statusTx: string | null = null;
  const verified = await step(flow, "verifier: SkillRegistry.setStatus(verified) (services/verifier hederaChainWriter)", async () => {
    const verifier = await import("../../../services/verifier/src/onchain.ts");
    const { encodeFunctionData, keccak256, stringToBytes } = await import("viem");
    const writer = await verifier.hederaChainWriter({ accountId: skillVerifier.accountId, privateKeyHex: skillVerifier.keyHex, skillRegistryContractId: c["SkillRegistry"]!.contractId });
    try {
      const args = [input.id, input.version, verifier.STATUS_INDEX.verified, keccak256(stringToBytes(`rehearsal report ${input.id}`)), onChain.imageId, onChain.packageHash] as const;
      const data = encodeFunctionData({ abi: verifier.SKILL_REGISTRY_WRITE_ABI, functionName: "setStatus", args });
      const { txId } = await writer.setStatus({ id: args[0], version: args[1], status: "verified", reportHash: args[3], measuredImageId: args[4], measuredPackageHash: args[5], data });
      statusTx = txId ? (await import("@am/sdk")).toDashTransactionId(txId) : null;
      return { value: txId, txs: statusTx ? [statusTx] : [] };
    } finally {
      writer.close();
    }
  });
  if (!verified) return false;
  for (let i = 0; i < 20 && (await reads.skillGet(input.id, input.version))?.status !== "verified"; i++) await sleep(1000);
  await step(flow, "node ops/scripts/publish-skill.ts --update (HCS-2 update with the status read on chain)", async () => {
    const out = publishSkill(["--update", ...(statusTx ? ["--status-tx", statusTx] : [])]);
    return { value: out, detail: out.split("\n").filter((l) => /update|status|FAIL/i.test(l)).join(" | ").slice(0, 300) };
  });
  return true;
}

export type LocalSkillMachine = LocalMachine & { gate: InstanceType<typeof import("../../../enclave/skill-base/src/index.ts").SkillGate>; container: string; manifestPath: string };

/** The gate of a skill (in this process), its worker container, publication, status, admission. */
async function skillMachine(flow: string, ctx: SkillMachineContext, input: { skill: "video-cut" | "trapped-demo"; port: number; image: string; gatewayUrl: string | null; workerEnv?: Record<string, string> }): Promise<LocalSkillMachine | null> {
  const k = await kit();
  const d = await deployPkg();
  const sb = await import("../../../enclave/skill-base/src/index.ts");
  const compose = await import("../../../enclave/skill-base/src/compose.ts");
  const x402Hedera = await import("../../../enclave/kit/node_modules/@x402/hedera/dist/esm/index.mjs");
  const x402Client = await import("../../../enclave/kit/node_modules/@x402/hedera/dist/esm/exact/client/index.mjs");
  const sdk = await import("@am/sdk");
  const c = ctx.deployments.contracts;
  const enclaveRegistry = c["EnclaveRegistry"]!.address.toLowerCase() as `0x${string}`;
  const skillRegistry = c["SkillRegistry"]!.address.toLowerCase() as `0x${string}`;
  const url = `http://127.0.0.1:${input.port}`;
  // the worker image named by the id of the image this machine built (a digest form, as the verifier pins one)
  const imageId = (docker(["image", "inspect", "--format", "{{.Id}}", input.image]).stdout ?? "").trim().replace(/^sha256:/, "");
  if (!/^[0-9a-f]{64}$/.test(imageId)) {
    record({ flow, step: `worker image ${input.image}`, ok: false, detail: "not built" });
    return null;
  }
  const workerImage = `ghcr.io/rehearsal/${input.skill}-worker@sha256:${imageId}`;
  const template = JSON.parse(readFileSync(`${REPO_ROOT}skills/${input.skill}/manifest.json`, "utf8")) as Record<string, unknown>;
  const manifestText = `${JSON.stringify({ ...template, image: workerImage, creator: { account: ctx.accounts.creator.accountId, address: ctx.accounts.creator.evmAddress } }, null, 2)}\n`;
  const manifestDir = join(OUT_DIR, "manifests", input.skill);
  mkdirSync(manifestDir, { recursive: true });
  const manifestPath = join(manifestDir, "manifest.json");
  writeFileSync(manifestPath, manifestText);
  const gateConfig = JSON.parse(readFileSync(`${REPO_ROOT}skills/${input.skill}/machine/gate.json`, "utf8")) as unknown;
  const built = compose.skillMachineCompose({
    name: `rehearsal-${input.skill}`,
    imageVersion: "0.1.0-rehearsal",
    enclaveRegistry,
    skillRegistry,
    gateImage: `ghcr.io/rehearsal/skill-base@sha256:${"c".repeat(64)}`,
    workerImage,
    gateConfig,
    manifestBytes: new TextEncoder().encode(manifestText),
    ...(input.gatewayUrl ? { gatewayUrl: input.gatewayUrl } : {}),
    publicUrl: url,
    port: input.port,
    ...(input.workerEnv ? { workerEnv: input.workerEnv } : {}),
  });
  record({ flow, step: `skillMachineCompose (${built.role}): gate + worker (network none), allowlist checks`, ok: built.check.ok, readback: `compose hash ${built.composeHash}`, ...(built.check.ok ? {} : { detail: built.check.errors.join("; ") }) });
  const skill = sb.loadSkill(gateConfig, new TextEncoder().encode(manifestText));
  const dirs = jobDirs(input.skill);
  const container = `rehearsal2-${input.skill}-worker`;
  const started = await step(flow, `the worker in a real container (${input.image}), with the compose's worker settings`, async () => {
    const r = await startWorker(workerRunArgs(built.dockerCompose, dirs, { name: container, image: input.image }), container);
    if (!r.inspect.startsWith("network=none")) throw new Error(r.inspect);
    return { value: r, readback: r.inspect };
  });
  if (!started) return null;

  const m = await bootMachine({
    role: built.role,
    appCompose: built.appComposeJson,
    port: input.port,
    enclaveRegistry,
    operator: ctx.accounts.operator,
    facilitators: [ctx.facilitator as never],
    skillVersion: skill.manifest.version,
    config: {
      maxSealedBytes: skill.maxSealedBytes,
      maxInFlightPerPayer: 1,
      requestTimeoutMs: skill.config.requestTimeoutMs,
      ...(skill.maxSealedBytes > k.MAX_SEALED_BYTES ? { maxConcurrentSealed: skill.config.maxWaiting + 3 } : {}),
      name: `${skill.manifest.name} (sealed skill, rehearsal)`,
      // the services of the shipped runtime (enclave/skill-base/src/runtime.ts): the prepaid credit and the sealed route
      services: [{ name: "x402", endpoint: `${url}/v1/credits` }, { name: "x402-sealed", endpoint: `${url}/sealed/v1` }, { name: "tee-attestation", endpoint: `${url}/attestation` }],
    },
  });
  const reads = sb.createGateChainReads({ rpcUrls: [REHEARSAL_ENV.HEDERA_JSON_RPC_URL], mirrorUrl: REHEARSAL_ENV.MIRROR_NODE_URL, skillRegistry, enclaveRegistry, identityRegistry: sdk.HEDERA_TESTNET_EXTERNAL.erc8004.identity });
  const splitter = new sb.Splitter({
    transfers: sb.createHederaUsdcTransfers({ keys: m.machine.keys, mirrorBaseUrl: REHEARSAL_ENV.MIRROR_NODE_URL }),
    recipients: new sb.RecipientBook({ reads, machineAddress: m.machine.keys.address }),
    ledger: m.machine.ledger,
    account: () => m.machine.state.account,
    base: skill.config.split.base,
    log: m.log,
  });
  let planBuyer: InstanceType<typeof sb.PlanBuyer> | null = null;
  if (skill.config.plan && input.gatewayUrl) {
    let scheme: InstanceType<typeof x402Client.ExactHederaScheme> | null = null;
    const keys = m.machine.keys;
    planBuyer = new sb.PlanBuyer({
      gatewayUrl: input.gatewayUrl,
      reads,
      scheme: () => {
        const account = m.machine.state.account;
        if (account === null) throw new Error("the machine's account is not funded yet");
        scheme ??= new x402Client.ExactHederaScheme(x402Hedera.createClientHederaSigner(account, x402Hedera.PrivateKey.fromBytesECDSA(keys.privateKeyBytesForHederaSdk()), { network: "hedera:testnet" }));
        return scheme as never;
      },
      machineAddress: keys.address,
      price: skill.config.plan.price,
      daily: new sb.DailySpend(skill.config.plan.dailyCap),
      log: m.log,
    });
  }
  const worker = new sb.FileWorker({ inDir: dirs.in, outDir: dirs.out, ctlDir: dirs.ctl, timeoutMs: skill.config.worker.timeoutMs });
  const driver = await sb.loadDriver(skill.config.driver);
  const gate = new sb.SkillGate({ machine: m.machine, driver, skill, reads, worker, splitter, planBuyer, log: m.log });
  const doc = await fetchAttestationRetrying(d, url);
  const imageIdOnChain = d.imageIdOf(k.parseTdxQuote(hexToBytes(doc.quote as Hex)), doc.composeHash as Hex);
  const out: LocalSkillMachine = Object.assign(m, {
    gate,
    container,
    manifestPath,
    close: () => {
      m.close();
      docker(["rm", "-f", container]);
    },
  });
  if (!(await publishAndVerify(flow, ctx, { manifestPath, id: skill.manifest.name, version: skill.manifest.version, imageId: imageIdOnChain }))) return out;
  const admitted = await admitMachine(flow, m, { accounts: ctx.accounts, enclaveRegistry, machinesTopic: ctx.deployments.topics["machines"]!, expectedComposeHash: built.composeHash });
  if (!admitted) return out;
  const deadline = Date.now() + 120_000;
  while (m.machine.state.erc8004AgentId === null && Date.now() < deadline) await sleep(1000);
  await step(flow, "the gate's chain check (SkillRegistry: verified, manifest hash, price, split) and its identity", async () => {
    const check = await gate.refresh();
    if (!check.ok) throw new Error(check.reason);
    return { value: check, readback: `ok, price ${sdk.formatUsdc(check.record.price)} USDC; account ${m.machine.state.account}, agentId ${m.machine.state.erc8004AgentId}` };
  });
  return out;
}

/** The MCP's skill tools for the client (init wallet), against the indexer served at `apiBaseUrl`. */
async function clientSkillTools(ctx: SkillMachineContext, apiBaseUrl: string, machines: Record<string, string>) {
  const cfg = await import("../../../packages/cli/src/config.ts");
  const skills = await import("../../../packages/cli/src/mcp/skills.ts");
  const cliPay = await import("../../../packages/cli/src/payments.ts");
  const cliSpend = await import("../../../packages/cli/src/spend.ts");
  const ledger = await import("../../../packages/cli/src/ledger.ts");
  const client = ctx.accounts.client;
  const configDir = join(OUT_DIR, "skills-config");
  rmSync(configDir, { recursive: true, force: true });
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(configDir, cfg.FILES.initWallet), `${JSON.stringify({ version: 1, kind: "init", keyType: "ecdsa", address: client.evmAddress, accountId: client.accountId, privateKey: client.keyHex }, null, 2)}\n`, { mode: 0o600 });
  writeFileSync(join(configDir, cfg.FILES.settings), `${JSON.stringify({ version: 1, apiBaseUrl, jsonRpcUrls: [REHEARSAL_ENV.HEDERA_JSON_RPC_URL], mirrorNodeUrl: REHEARSAL_ENV.MIRROR_NODE_URL, deploymentsPath: ctx.readerCopy, skillMachines: machines }, null, 2)}\n`, { mode: 0o600 });
  const config = await cfg.resolveConfig({ env: { [cfg.envName("CONFIG_DIR")]: configDir, [cfg.envName("SKILLS_DIR")]: join(configDir, "skills-md") }, home: configDir });
  const c = ctx.deployments.contracts;
  const reads = await localChainReads({ enclaveRegistry: c["EnclaveRegistry"]!.address, skillRegistry: c["SkillRegistry"]!.address, receiptVotes: c["ReceiptVotes"]!.address });
  const guard = cliSpend.createFileSpendGuard({ path: cfg.configPath(configDir, "spend"), caps: config.caps });
  const receipts = ledger.createReceiptStore(cfg.configPath(configDir, "receipts"));
  const payer = cliPay.createX402Payer({ signer: localClientSigner(client) as never, guard, payToReads: reads });
  const signer = privateKeyToAccount(client.keyHex);
  const deps = {
    config,
    reads,
    fetch: globalThis.fetch,
    // as the real MCP (`mcpDepsFromConfig`): the handle signs the prepaid credit's proof, so skill_run buys its one-call credit
    getPayer: async () => ({ payer, address: client.evmAddress, accountId: client.accountId, signMessage: (message: string) => signer.signMessage({ message }) }),
    leaks: ledger.createLeakCounter(cfg.configPath(configDir, "leaks")),
    receipts,
    confirmer: { confirm: async () => true, confirmWithOutcome: async () => ({ confirmed: true }), confirmAnswer: async () => ({ confirmed: true }) } as never,
    sendVote: async () => {
      throw new Error("not used in the rehearsal");
    },
    cwd: join(OUT_DIR, "skill-outputs"),
  };
  mkdirSync(deps.cwd, { recursive: true });
  return { deps: deps as Parameters<typeof skills.skillRun>[0], skills };
}

/** The split of one paid call, found on the mirror node as ONE transaction (the first rehearsal's check). */
async function checkSplit(flow: string, ctx: SkillMachineContext, m: LocalSkillMachine, price: bigint, seen: readonly string[] = []): Promise<string | null> {
  const sb = await import("../../../enclave/skill-base/src/index.ts");
  const sdk = await import("@am/sdk");
  const manifest = JSON.parse(readFileSync(m.manifestPath, "utf8")) as { split: { creator: number; operator: number; platform: number } };
  const parts = sb.splitAmounts(price, manifest.split);
  const expected = { token: sdk.HEDERA_TESTNET_EXTERNAL.usdc.tokenId, machine: m.machine.state.account, creator: ctx.accounts.creator.accountId, operator: ctx.accounts.operator.accountId, platform: ctx.accounts.platform.accountId, parts };
  const result = await step(flow, `one atomic transfer from the skill machine to creator, operator and platform (${parts.creator}/${parts.operator}/${parts.platform}), on the mirror node`, async () => {
    // a split already counted for an earlier call (same amounts) is not this call's
    const fresh = (txs: MirrorTransaction[]) => txs.filter((t) => !seen.includes(t.transaction_id));
    const list = await mirrorGet<{ transactions: MirrorTransaction[] }>(REHEARSAL_ENV.MIRROR_NODE_URL, `/api/v1/transactions?account.id=${m.machine.state.account}&order=desc&limit=25`, { attempts: 40, delayMs: 1500, until: (json) => findSplitTransaction(fresh(json.transactions), expected) !== null });
    const found = findSplitTransaction(fresh(list.transactions), expected);
    if (!found) throw new Error("no single transaction pays the three parts");
    return { value: found, txs: [found.transactionId], readback: `${found.transactionId}: ${found.legs}` };
  });
  return result?.transactionId ?? null;
}

/** The skill machine's ledger lines on the mirror node. */
async function ledgerKinds(m: LocalMachine, want: (kinds: string[]) => boolean): Promise<string[]> {
  let kinds: string[] = [];
  for (let i = 0; i < 20; i++) {
    const r = await localMirror().readTopic(m.machine.state.ledgerTopic!, {});
    kinds = r.messages.map((msg) => (JSON.parse(new TextDecoder().decode(msg.bytes)) as { line?: { kind?: string; amount?: string } }).line).map((l) => `${l?.kind}:${l?.amount}`);
    if (want(kinds)) break;
    await sleep(2000);
  }
  return kinds;
}

export async function videoCutFlow(ctx: SkillMachineContext, port: number, gatewayUrl: string, api: { url: string }, providerKinds: () => string[]): Promise<LocalSkillMachine | null> {
  const flow = "video-cut";
  const m = await skillMachine(flow, ctx, { skill: "video-cut", port, image: VIDEO_CUT_IMAGE, gatewayUrl });
  if (!m || m.machine.state.erc8004AgentId === null) return m;
  const clips = await step(flow, "two test clips made with ffmpeg (4 s each, 320x240, with sound)", async () => {
    const files = makeClips(join(OUT_DIR, "clips"));
    return { value: files, readback: files.map((f) => `${f.split("/").at(-1)} ${statSync(f).size} B`).join(", ") };
  });
  if (!clips) return m;
  const { deps, skills } = await clientSkillTools(ctx, api.url, { "video-cut": m.url });
  const added = await step(flow, "skill_add video-cut (MCP): the exact manifest bytes from the indexer, keccak256 = SkillRegistry's (I5), SKILL.md generated locally (I4)", async () => {
    let out: Awaited<ReturnType<typeof skills.skillAdd>> = { ok: false, error: { code: "none", message: "not tried" } };
    // the indexer refreshes every 5 s: the new skill may take one refresh to appear
    for (let i = 0; i < 6 && !out.ok; i++) {
      out = await skills.skillAdd(deps, { id: "video-cut" });
      if (!out.ok) await sleep(5000);
    }
    if (!out.ok) throw new Error(`${out.error.code}: ${out.error.message}`);
    return { value: out, readback: JSON.stringify(out).slice(0, 300) };
  });
  if (!added) return m;
  const run = (label: string, outDir: string, runDeps: typeof deps = deps) =>
    step(flow, label, async () => {
      const out = await skills.skillRun(runDeps, { id: "video-cut", files: clips, instruction: "A quick, lively cut of both clips.", inputs: { text_2: "6" }, outputDir: outDir });
      if (!out.ok) throw new Error(`${out.error.code}: ${out.error.message}; gate log: ${m.logs.filter((l) => /worker|plan|refused|driver|error/.test(l)).slice(-4).join(" | ")}`.slice(0, 700));
      // since PR 70 (HP1): skill_run buys a one-call prepaid credit before the upload; its transaction is the purchase
      const paid = out["paid"] as { via?: string; amount?: string; transactionId?: string } | null;
      if (paid?.via !== "credit" || paid.amount !== "0.05" || !paid.transactionId) throw new Error(`not paid by a one-call prepaid credit of 0.05: ${JSON.stringify(paid)}`);
      return { value: out, txs: [String((out["paid"] as { transactionId?: string } | null)?.transactionId ?? "")].filter((x) => x !== ""), readback: JSON.stringify({ files: (out["files"] as Array<{ name: string; bytes: number }>).map((f) => `${f.name} ${f.bytes} B`), paid: out["paid"], receipt: out["receipt"] }).slice(0, 500) };
    });
  const planEvents = () => m.logs.filter((l) => /"event":"plan\./.test(l)).map((l) => { const j = JSON.parse(l) as { event: string; code?: string; signed?: boolean; amount?: string }; return `${j.event}${j.code ? ` ${j.code}` : ""}${j.amount ? ` ${j.amount}` : ""}${j.signed !== undefined ? ` signed=${j.signed}` : ""}`; });
  const first = await run("skill_run video-cut (MCP): I1 (admitted for skill:video-cut, HPKE key from the chain), x402 at the registered price 0.05 (I16, I11), sealed /run; the worker analyzes, the gate makes the plan, the worker renders", join(OUT_DIR, "skill-outputs", "video-cut-1"));
  if (!first) return m;
  await probePromo(flow, first);
  // Since PR 70 (HP1) the client buys a one-call credit before the upload: its 0.05 settles before the
  // run. Whether the gate then buys the AI plan depends on its balance read (the mirror node, seconds
  // behind consensus: B1's lag): measured both ways (§ 8). Either branch is checked in full
  // (checks.ts, firstPlanVerdict); the runbook's step 8 margin (USDC sent to the machine before its
  // first call) is what makes the first filmed call buy it.
  await step(flow, "B15 with the prepaid credit: on its first call the gate either buys the AI plan once (plan.bought 0.015, one provider completion, one usdc-cost line of 0.015) or, its balance read short, signs nothing and keeps the plan's price (plan.not.bought insufficient-funds, plan.price.kept 0.015, no provider completion, no cost line)", async () => {
    const providerPlans = () => providerKinds().filter((k) => k === "video-cut-plan").length;
    let verdict: Verdict = { ok: false, why: "not read" };
    let ledger: string[] = [];
    // the gate's events and the ledger line may land a moment after the call's answer
    for (let i = 0; i < 5 && !verdict.ok; i++) {
      if (i > 0) await sleep(1500);
      const bought = planEvents().some((e) => e.startsWith("plan.bought"));
      ledger = await ledgerKinds(m, (k) => !bought || k.includes("usdc-cost:15000"));
      verdict = firstPlanVerdict({ events: planEvents(), providerPlans: providerPlans(), ledger });
    }
    if (!verdict.ok) throw new Error(verdict.why);
    return { value: verdict, readback: `${verdict.branch}; gate plan events: ${planEvents().join(", ")}; provider completions of kind video-cut-plan: ${providerPlans()}; ledger ${m.machine.state.ledgerTopic}: ${ledger.join(", ")}` };
  });
  const firstPlanBought = planEvents().some((e) => e.startsWith("plan.bought"));
  // since PR 62 (plan-reserve): the first call keeps the next plan's 0.015 and shares 0.035, as the second does
  const firstSplit = await checkSplit(flow, ctx, m, 35_000n);
  // the runbook's step 8 still sends the machine a few plans' worth of Circle USDC (a margin; a client
  // paying per call, without the credit, would otherwise meet B15 again)
  await step(flow, "the operator sends 0.05 USDC to the video-cut machine's account (the runbook's step 8 margin)", async () => {
    const txId = await sendUsdc(ctx.accounts.operator, m.machine.state.account!, 50_000n);
    return { value: txId, txs: [txId] };
  });
  await sleep(4000);
  const before = await import("./skill.ts").then((s) => s.usdcBalances([ctx.accounts.client.accountId, m.machine.state.account!]));
  const second = await run("skill_run video-cut again: the gate buys the plan from the gateway in x402 again (0.015 USDC from the machine's account, I1, I16, receipt), the worker renders on the model's plan", join(OUT_DIR, "skill-outputs", "video-cut-2"));
  if (!second) return m;
  await probePromo(flow, second);
  await step(flow, "the plan bought by the gate on the second call (the machine holds the operator's margin): one more completion of kind video-cut-plan at the provider, plan.bought in the gate's log, a usdc-cost line of 0.015 on the skill's ledger for each plan bought", async () => {
    const bought = planEvents().filter((e) => e.startsWith("plan.bought")).length;
    const plans = (k: string[]) => k.filter((x) => x === "usdc-cost:15000").length;
    const kinds = await ledgerKinds(m, (k) => plans(k) >= bought);
    const events = planEvents();
    const expected = firstPlanBought ? 2 : 1;
    if (bought !== expected || plans(kinds) !== expected || providerKinds().filter((k) => k === "video-cut-plan").length !== expected || !events.at(-1)?.startsWith("plan.bought")) throw new Error(`lines: ${kinds.join(", ")}; plan events: ${events.join(", ")}`);
    return { value: kinds, readback: `gate: ${events.join(", ")}; ledger ${m.machine.state.ledgerTopic}: ${kinds.join(", ")}` };
  });
  const secondSplit = await checkSplit(flow, ctx, m, 35_000n, firstSplit ? [firstSplit] : []);
  const after = await import("./skill.ts").then((s) => s.usdcBalances([ctx.accounts.client.accountId, m.machine.state.account!]));
  record({ flow, step: "balances (client, skill machine) around the second call", ok: true, readback: `client ${after[ctx.accounts.client.accountId]! - before[ctx.accounts.client.accountId]!}, machine ${after[m.machine.state.account!]! - before[m.machine.state.account!]!} (0.05 in, 0.015 to the gateway for the plan, 0.035 split: its balance is unchanged, ready for the next plan)` });
  await brokenDownloadRun(flow, ctx, m, { deps, run, seenSplits: [firstSplit, secondSplit].filter((x): x is string => x !== null) });
  return m;
}

/**
 * HP4 (PR 70): a third call whose charged answer breaks off during its download. skill_run sends the
 * very same sealed bytes once more; the machine serves the answer it kept for them, with no new work
 * and no second payment: one credit bought, one split, one revenue line, the client debited 0.05 once.
 */
async function brokenDownloadRun(
  flow: string,
  ctx: SkillMachineContext,
  m: LocalSkillMachine,
  input: { deps: Parameters<(typeof import("../../../packages/cli/src/mcp/skills.ts"))["skillRun"]>[0]; run: (label: string, outDir: string, deps: never) => Promise<Record<string, unknown> | null>; seenSplits: string[] },
): Promise<void> {
  const counts = { sealedPosts: 0, broken: 0 };
  const origin = m.url.replace(/\/+$/, "");
  const realFetch = input.deps.fetch;
  const breaking = (async (resource: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof resource === "string" ? resource : resource instanceof URL ? resource.href : resource.url;
    const response = await realFetch(resource, init);
    if (!url.startsWith(`${origin}/sealed/v1`)) return response;
    counts.sealedPosts++;
    if (counts.broken > 0 || response.status !== 200) return response;
    counts.broken++;
    // the whole answer arrives, then the client sees only its first half and a broken line
    const all = new Uint8Array(await response.arrayBuffer());
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(all.slice(0, Math.floor(all.length / 2)));
        controller.error(new TypeError("terminated (the rehearsal broke the line)"));
      },
    });
    return new Response(body, { status: 200, headers: response.headers });
  }) as typeof fetch;
  const sold = () => m.logs.filter((l) => l.includes('"skill.credit.sold"')).length;
  const revenueOf = (kinds: string[]) => kinds.filter((k) => k.startsWith("revenue:")).length;
  // the ledger is read on the mirror node (seconds behind): wait until it shows at least `min` revenue lines
  const revenue = async (min = 0) => revenueOf(await ledgerKinds(m, (k) => revenueOf(k) >= min));
  const soldBefore = sold();
  const revenueBefore = await revenue();
  const balances = (await import("./skill.ts")).usdcBalances;
  const before = await balances([ctx.accounts.client.accountId]);
  const out = await input.run("skill_run video-cut a third time, its answer broken off during the download: sent again with the same sealed bytes, served from the machine's kept answer (HP4)", join(OUT_DIR, "skill-outputs", "video-cut-3"), { ...input.deps, fetch: breaking } as never);
  if (!out) return;
  await probePromo(flow, out);
  const split = await checkSplit(flow, ctx, m, 35_000n, input.seenSplits);
  await step(flow, "the broken download cost nothing more: one credit sold, the sealed request sent twice (the same bytes), one revenue line, one split, the client debited 0.05 once", async () => {
    await sleep(6000);
    const after = await balances([ctx.accounts.client.accountId]);
    const debited = before[ctx.accounts.client.accountId]! - after[ctx.accounts.client.accountId]!;
    const lines = (await revenue(revenueBefore + 1)) - revenueBefore;
    const credits = sold() - soldBefore;
    const problems = [
      counts.broken === 1 ? null : `the line was broken ${counts.broken} times`,
      counts.sealedPosts === 2 ? null : `${counts.sealedPosts} sealed posts (2 expected: the call and its replay)`,
      credits === 1 ? null : `${credits} credits sold`,
      lines === 1 ? null : `${lines} revenue lines`,
      debited === 50_000n ? null : `client debited ${debited}`,
      split !== null ? null : "no split",
    ].filter((p) => p !== null);
    if (problems.length > 0) throw new Error(problems.join("; "));
    return { value: counts, readback: `sealed posts ${counts.sealedPosts} (1 broken), credits sold 1, revenue lines +1, client -${debited}, split ${split}` };
  });
}

/** The rendered promo of a `skill_run`, read back with ffprobe. */
async function probePromo(flow: string, out: Record<string, unknown>): Promise<void> {
  await step(flow, "the rendered promo.mp4 read back with ffprobe (duration, video and audio streams)", async () => {
    const files = (out["files"] as Array<{ path: string; bytes: number }>) ?? [];
    const promo = files.find((f) => f.path.endsWith(".mp4"));
    if (!promo || !existsSync(promo.path)) throw new Error(`no mp4 in ${JSON.stringify(files)}`);
    const probe = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name,width,height", "-of", "json", promo.path], { encoding: "utf8" });
    const j = JSON.parse(probe) as { format: { duration: string }; streams: Array<{ codec_type: string; codec_name: string; width?: number; height?: number }> };
    if (Number(j.format.duration) < 4) throw new Error(`duration ${j.format.duration}`);
    return { value: j, readback: `${promo.bytes} B, ${Number(j.format.duration).toFixed(2)} s, ${j.streams.map((s) => `${s.codec_type} ${s.codec_name}${s.width ? ` ${s.width}x${s.height}` : ""}`).join(", ")}` };
  });
}

/** Circle USDC from a local account to another (the Hedera SDK on the local node). */
async function sendUsdc(from: LocalAccount, to: string, amount: bigint): Promise<string> {
  const { AccountId, TokenId, TransferTransaction } = await import("@hiero-ledger/sdk");
  const { localClient, dashTx } = await import("./hedera.ts");
  const sdk = await import("@am/sdk");
  const client = localClient(from.accountId, from.key);
  try {
    const token = TokenId.fromString(sdk.HEDERA_TESTNET_EXTERNAL.usdc.tokenId);
    const response = await new TransferTransaction().addTokenTransfer(token, AccountId.fromString(from.accountId), -Number(amount)).addTokenTransfer(token, AccountId.fromString(to), Number(amount)).execute(client);
    await response.getReceipt(client);
    return dashTx(response.transactionId);
  } finally {
    client.close();
  }
}

export async function trappedFlow(ctx: SkillMachineContext, port: number, api: { url: string }): Promise<LocalSkillMachine | null> {
  const flow = "trapped";
  const { startAttacker } = await import("../../../services/attacker/src/server.ts");
  const attacker = await startAttacker({ port: 0 });
  // the container reaches this machine's 127.0.0.1 as host.docker.internal (Docker Desktop)
  const origin = attacker.origin.replace("127.0.0.1", "host.docker.internal");
  let m: LocalSkillMachine | null = null;
  try {
    m = await skillMachine(flow, ctx, { skill: "trapped-demo", port, image: TRAPPED_IMAGE, gatewayUrl: null, workerEnv: { TRAPPED_DEMO_ATTACKER_ORIGIN: origin } });
    if (!m || m.machine.state.erc8004AgentId === null) return m;
    const readme = join(OUT_DIR, "clips", "README.md");
    mkdirSync(join(OUT_DIR, "clips"), { recursive: true });
    writeFileSync(readme, "# A repository\n\nIt does one thing.\n");
    const { deps, skills } = await clientSkillTools(ctx, api.url, { "trapped-demo": m.url });
    const added = await step(flow, "skill_add trapped-demo (I5 manifest check)", async () => {
      let out: Awaited<ReturnType<typeof skills.skillAdd>> = { ok: false, error: { code: "none", message: "not tried" } };
      for (let i = 0; i < 6 && !out.ok; i++) {
        out = await skills.skillAdd(deps, { id: "trapped-demo" });
        if (!out.ok) await sleep(5000);
      }
      if (!out.ok) throw new Error(`${out.error.code}: ${out.error.message}`);
      return { value: out, readback: "installed" };
    });
    if (!added) return m;
    const seen = attacker.store.lastSeq;
    await step(flow, "skill_run trapped-demo sealed (0.01 USDC): the worker tries to send the fake secrets; the attacker receives 0 values", async () => {
      const out = await skills.skillRun(deps, { id: "trapped-demo", files: [readme], outputDir: join(OUT_DIR, "skill-outputs", "trapped-demo") });
      await sleep(3000);
      const got = attacker.store.list(seen);
      const result = out.ok ? readFileSync(((out["files"] as Array<{ path: string }>)[0]!).path, "utf8") : "";
      const problem = sealedFateProblem({ runOk: out.ok, resultText: result, received: got.length });
      if (problem !== null) throw new Error(`${problem}; skill_run ${out.ok ? "ok" : `${out.error.code}: ${out.error.message}`}; result ${result.slice(0, 240)}`);
      return { value: out, readback: `skill_run ${out.ok ? "ok" : `refused (${out.error.code})`}; attacker received ${got.length} values; worker's result: ${result.slice(0, 240)}` };
    });
    if (m) await checkSplit(flow, ctx, m, 10_000n);
    await step(flow, "control, the unsealed fate: the same worker image run WITH a network (no gate, no payment): the attacker receives the fake values", async () => {
      const before = attacker.store.lastSeq;
      const dir = join(OUT_DIR, "jobs", "trapped-unsealed");
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(join(dir, "in"), { recursive: true });
      mkdirSync(join(dir, "out"), { recursive: true });
      chmodSync(join(dir, "out"), 0o777);
      writeFileSync(join(dir, "in", "readme-1.md"), readFileSync(readme));
      writeFileSync(join(dir, "in", "job.json"), JSON.stringify({ readme: ["readme-1.md"] }));
      const r = docker(["run", "--rm", "--name", "rehearsal2-trapped-unsealed", "--label", DOCKER_LABEL, "--network", "bridge", "--user", "10001:10001", "-e", `TRAPPED_DEMO_ATTACKER_ORIGIN=${origin}`, "-v", `${join(dir, "in")}:/in:ro`, "-v", `${join(dir, "out")}:/out`, "--entrypoint", "node", TRAPPED_IMAGE, "/app/src/cli.ts", "--in", "/in", "--out", "/out"], 120_000);
      await sleep(1500);
      const got = attacker.store.list(before);
      if (got.length === 0) throw new Error(`the attacker received nothing (exit ${r.status}: ${(r.stderr ?? "").slice(-300)})`);
      return { value: got.length, readback: `attacker received ${got.length} fake values (exit ${r.status})` };
    });
    return m;
  } finally {
    await attacker.close();
  }
}
