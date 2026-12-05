#!/usr/bin/env node
/**
 * `verify <skill dir> [--dry-run]` (spec S5 § 8): builds, analyses and runs one skill package,
 * writes its report, and (without `--dry-run`) sets its status on Hedera.
 *
 *   node services/verifier/src/cli.ts skills/video-cut --dry-run
 *
 * Options: `--out <dir>` (where the report is written, default `./verify-reports`),
 * `--machine-template <file>`, `--published-image-id 0x…` and `--published-package-hash 0x…`
 * (instead of reading `SkillRegistry`), `--deployments <file>`,
 * `--worker-image <repo>@sha256:<digest>` (reuse the image our dry run built and pushed, after
 * checking its record `<out>/<id>-<version>.worker-image.json`, or `--worker-record <file>`, names
 * the same build inputs as the package now: `src/reuse.ts`; never rebuilt then).
 * Settings (environment, see the README): VERIFIER_PUSH_REPOSITORY, VERIFIER_MACHINE_TEMPLATE,
 * VERIFIER_REPORT_BASE_URL, VERIFIER_DEMO_SKILLS, VERIFIER_DEPLOYMENTS_FILE, VERIFIER_BUILD_TIMEOUT_MS,
 * HEDERA_JSON_RPC_BACKUP_URL; live only: VERIFIER_ACCOUNT_ID, VERIFIER_PRIVATE_KEY (never printed).
 *
 * Exit codes: 0 a status was given (any status), 1 the verifier failed (nothing set), 2 bad usage
 * or no Docker 23+ with buildx (checked first: no report, nothing set).
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { DeploymentsSchema, requireContract } from "@am/sdk";
import { DOCKER_MISSING, dockerCli, dockerMissing } from "./docker.ts";
import { parseMachineTemplate, type MachineTemplate } from "./hashes.ts";
import { hederaChainWriter, publishVerification, type ChainWriter } from "./onchain.ts";
import { readPublished } from "./published.ts";
import { workerImageRecord } from "./reuse.ts";
import { findGitleaks } from "./secrets.ts";
import { hostInputMaker } from "./testRun.ts";
import type { Published } from "./types.ts";
import { VerifierError, readPackageId, verifySkillPackage } from "./verify.ts";

const USAGE = "usage: verify <skill dir> [--dry-run] [--out <dir>] [--machine-template <file>] [--published-image-id 0x...] [--published-package-hash 0x...] [--deployments <file>] [--worker-image <repo>@sha256:<digest> [--worker-record <file>]]";
const BYTES32 = /^0x[0-9a-fA-F]{64}$/;

class UsageError extends Error {}

function fail(code: number, message: string): never {
  process.stderr.write(`verify: ${message}\n`);
  process.exit(code);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      "dry-run": { type: "boolean", default: false },
      out: { type: "string" },
      "machine-template": { type: "string" },
      "published-image-id": { type: "string" },
      "published-package-hash": { type: "string" },
      deployments: { type: "string" },
      "worker-image": { type: "string" },
      "worker-record": { type: "string" },
    },
  });
  const args = positionals[0] === "verify" ? positionals.slice(1) : positionals;
  if (args.length !== 1) throw new UsageError(USAGE);
  const packageDir = resolve(args[0] as string);
  const env = process.env;
  const dryRun = values["dry-run"] === true;

  // Docker first: without it the build would fail and read as a rejected skill. Exit 2, no report,
  // nothing read from or written to Hedera.
  const missing = await dockerMissing(env.DOCKER_BINARY ? { binary: env.DOCKER_BINARY } : {});
  if (missing !== null) throw new UsageError(`${DOCKER_MISSING} (${missing})`);

  const templatePath = values["machine-template"] ?? env.VERIFIER_MACHINE_TEMPLATE;
  const machineTemplate: MachineTemplate | null = templatePath ? parseMachineTemplate(JSON.parse(await readFile(templatePath, "utf8"))) : null;
  const deploymentsPath = values.deployments ?? env.VERIFIER_DEPLOYMENTS_FILE ?? "deployments/hedera-testnet.json";
  const deployments = await readFile(deploymentsPath, "utf8")
    .then((t) => DeploymentsSchema.parse(JSON.parse(t)))
    .catch(() => null);

  // A machine image built on another architecture is emulated: video-cut's ffmpeg layer then takes
  // longer than the 15-minute default (measured 5/12 on an ARM Mac): VERIFIER_BUILD_TIMEOUT_MS raises it.
  const buildTimeoutText = env.VERIFIER_BUILD_TIMEOUT_MS?.trim() ?? "";
  if (buildTimeoutText !== "" && !/^[1-9]\d{4,7}$/.test(buildTimeoutText)) throw new UsageError("VERIFIER_BUILD_TIMEOUT_MS must be a whole number of milliseconds, 10000 to 99999999");
  const docker = dockerCli({ ...(env.DOCKER_BINARY ? { binary: env.DOCKER_BINARY } : {}), ...(buildTimeoutText !== "" ? { buildTimeoutMs: Number(buildTimeoutText) } : {}) });
  const demoSkills = new Set((env.VERIFIER_DEMO_SKILLS ?? "trapped-demo").split(",").map((s) => s.trim()).filter(Boolean));

  // The published fingerprints: from the command line, else from SkillRegistry once the manifest is read.
  let published: Published | null = null;
  const pubImage = values["published-image-id"];
  const pubPackage = values["published-package-hash"];
  if (pubImage !== undefined || pubPackage !== undefined) {
    if (!pubImage || !pubPackage || !BYTES32.test(pubImage) || !BYTES32.test(pubPackage)) throw new UsageError("--published-image-id and --published-package-hash go together, each 0x + 64 hex digits");
    published = { imageId: pubImage.toLowerCase() as `0x${string}`, packageHash: pubPackage.toLowerCase() as `0x${string}` };
  } else if (deployments?.contracts.SkillRegistry) {
    // The same guarded read as the verification (a plain file, no link, 64 KB at most); never echoed.
    const id = await readPackageId(packageDir);
    if (id !== null) {
      const entry = await readPublished({ skillRegistry: deployments.contracts.SkillRegistry.address, id: id.name, version: id.version, backupRelayUrl: env.HEDERA_JSON_RPC_BACKUP_URL ?? null });
      if (entry !== null) published = { imageId: entry.imageId, packageHash: entry.packageHash };
    }
  }

  const outDir = resolve(values.out ?? "verify-reports");
  // The image our dry run built and pushed, and that dry run's record (checked in verifySkillPackage).
  let reuse: { imageRef: string; record: unknown } | undefined;
  const reuseImage = values["worker-image"];
  if (reuseImage === undefined && values["worker-record"] !== undefined) throw new UsageError("--worker-record goes with --worker-image");
  if (reuseImage !== undefined) {
    const id = await readPackageId(packageDir);
    if (id === null) throw new UsageError("--worker-image needs a package whose manifest names the skill and its version");
    const recordPath = values["worker-record"] ?? join(outDir, `${id.name}-${id.version}.worker-image.json`);
    const recordText = await readFile(recordPath, "utf8").catch(() => null);
    if (recordText === null) throw new UsageError(`--worker-image: no dry-run record at ${recordPath} (run the dry run first with the same --out, or give --worker-record)`);
    let record: unknown;
    try {
      record = JSON.parse(recordText);
    } catch {
      throw new UsageError(`--worker-image: the record at ${recordPath} is not JSON`);
    }
    reuse = { imageRef: reuseImage.trim(), record };
  }

  const outcome = await verifySkillPackage(
    { packageDir, published, ...(reuse ? { reuse } : {}) },
    {
      builder: docker,
      sandbox: docker,
      inputs: hostInputMaker(env.FFMPEG_BINARY ?? "ffmpeg"),
      secretScanner: await findGitleaks(env.GITLEAKS_BINARY ?? "gitleaks"),
      machineTemplate,
      pushRepository: env.VERIFIER_PUSH_REPOSITORY?.trim() || null,
      demoSkills,
    },
  );

  await mkdir(outDir, { recursive: true });
  const name = `${outcome.report.skill ?? "unknown"}-${outcome.report.version ?? "0.0.0"}.json`;
  // The exact bytes behind reportHash: anyone can hash the served file again.
  await writeFile(join(outDir, name), outcome.reportJson);
  // Where the worker image goes (I13): the manifest's `image` and the skill compose's `workerImage`
  // (skills/<id>/machine/compose.json) name exactly this pinned image.
  const workerFile = name.replace(/\.json$/, ".worker-image.json");
  // It also records the image's build inputs: a later run may reuse this image (--worker-image) only for the same inputs.
  const record = workerImageRecord(outcome.report);
  if (record !== null) await writeFile(join(outDir, workerFile), `${JSON.stringify(record, null, 2)}\n`);
  const reportUrl = `${(env.VERIFIER_REPORT_BASE_URL ?? "https://example.invalid/verify-reports").replace(/\/+$/, "")}/${name}`;

  let writer: (ChainWriter & { close(): void }) | null = null;
  let onchain: unknown = null;
  if (outcome.report.skill !== null) {
    if (!dryRun) {
      if (!env.VERIFIER_REPORT_BASE_URL?.startsWith("https://")) throw new UsageError("VERIFIER_REPORT_BASE_URL (https) is needed to publish");
      if (!env.VERIFIER_ACCOUNT_ID || !env.VERIFIER_PRIVATE_KEY) throw new UsageError("VERIFIER_ACCOUNT_ID and VERIFIER_PRIVATE_KEY are needed to publish (or use --dry-run)");
      if (!deployments?.contracts.SkillRegistry?.contractId || !deployments.topics.verify) throw new UsageError("the deployments file has no SkillRegistry contract id or verify topic");
      writer = await hederaChainWriter({ accountId: env.VERIFIER_ACCOUNT_ID, privateKeyHex: env.VERIFIER_PRIVATE_KEY, skillRegistryContractId: requireContract(deployments, "SkillRegistry").contractId });
    }
    try {
      onchain = await publishVerification({ outcome, reportUrl, verifyTopic: deployments?.topics.verify || "0.0.0", machineTemplate, writer });
    } catch (error) {
      onchain = { refused: error instanceof Error ? error.message.split("\n")[0] : "refused" };
    } finally {
      writer?.close();
    }
  }

  process.stdout.write(`${outcome.report.summary}\n`);
  process.stdout.write(`${JSON.stringify({ report: join(outDir, name), reportHash: outcome.reportHash, workerImage: outcome.workerImage, workerImageReused: reuse !== undefined, workerImageFile: outcome.workerImage === null ? null : join(outDir, workerFile), measured: outcome.report.measured, onchain }, null, 2)}\n`);
}

try {
  await main();
} catch (error) {
  if (error instanceof UsageError) fail(2, error.message);
  // Never print an error object: it could carry settings. The message only.
  fail(1, error instanceof VerifierError ? error.message : `failed: ${error instanceof Error ? error.message.split("\n")[0] : "error"}`);
}
