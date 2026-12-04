/**
 * One verification (spec S5 § 8, ARCHITECTURE F5 step 3): the manifest, the Dockerfile, the
 * build from source, the rules, the network-less run, the fingerprints (I13), the status.
 *
 * Status (spec S5 § 8.5, spec S1 § 2):
 * - `rejected`: manifest refused (§ 1, including a name that talks to the agent, I4), Dockerfile outside our template, package refused
 *   (links, limits), build or run failed, a published fingerprint different from the measured
 *   one (I13), or a manifest `image` that is not the image built here;
 * - `flagged`: a risky behaviour found (network, reads outside `/in`, obfuscated code,
 *   secrets), but the image builds and the run passes;
 * - `verified`: nothing found, and the run passes.
 *
 * The verifier's own failures (Docker unreachable, no test input can be made) are thrown as
 * `VerifierError`: no status is given then, and nothing goes on chain.
 */
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, mkdtemp, open, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRAND, SkillManifestSchema, canonicalJson, checkSkillManifestMediaTypes, checkSkillManifestNames, type SkillManifest } from "@am/sdk";
import { ContextError, stageContext } from "./context.ts";
import { DockerError, type ImageBuilder, type SandboxRunner } from "./docker.ts";
import { isIgnored, parseDockerignore } from "./dockerignore.ts";
import { PACKAGE_FORMAT, machineImageId, manifestHashOf, packageHashOf, reportHashOf, sha256Hex, skillMdFor, type MachineTemplate } from "./hashes.ts";
import { RULES_VERSION, analysePackageJson, analyseText, isMediaFile } from "./rules.ts";
import { isDemoFakeValue, scanSecrets, type SecretScanner } from "./secrets.ts";
import { BUILD_INPUTS_LABEL, buildInputsOf, reuseProblems } from "./reuse.ts";
import { checkWorkerCommands, prepareDockerfile, readTemplate, SUPERVISOR_CONTEXT, workerWrapperStage } from "./template.ts";
import { derivePlan, readPlan, runTestPlan, type TestInputMaker, type TestPlan } from "./testRun.ts";
import type { BuildInputs, CheckResult, Finding, FindingKind, Published, SkillStatusVerdict, VerifyReport } from "./types.ts";

export const VERIFIER_VERSION = "0.1.0";
export const MAX_EVIDENCE = 50;
const MANIFEST_MAX_BYTES = 64 * 1024;
const TEXT_MAX_BYTES = 2 * 1024 * 1024;

export class VerifierError extends Error {
  override name = "VerifierError";
}

export type VerifyDeps = {
  builder: ImageBuilder;
  sandbox: SandboxRunner;
  inputs: TestInputMaker;
  /** gitleaks, or null when it is not installed (the built-in patterns always run). */
  secretScanner: SecretScanner | null;
  /** The skill machine to measure the imageId (null: the imageId is not computed). */
  machineTemplate: MachineTemplate | null;
  /** Where the built image is pushed (`ghcr.io/org/skills`); null keeps it local. */
  pushRepository: string | null;
  /** Skills of ours that are demos on purpose: their summary says "(demo, harmless)". */
  demoSkills: ReadonlySet<string>;
  plansDir?: string;
  runTimeoutMs?: number;
  /** The skill base's supervisor (`@am/skill-base/worker/supervisor`): the worker image's entry point. */
  supervisorPath?: string;
};

/** The supervisor file of the skill base, as the skill machine's worker runs it. */
export function defaultSupervisorPath(): string {
  return createRequire(import.meta.url).resolve("@am/skill-base/worker/supervisor");
}

export type VerifyInput = {
  packageDir: string;
  /** The fingerprints the creator published (SkillRegistry), or null when not known yet. */
  published: Published | null;
  /**
   * Reuse the worker image a dry run of ours built and pushed, instead of rebuilding it
   * (`--worker-image`, `src/reuse.ts`): the image (`<push repository>@sha256:<digest>`) and the
   * dry run's record (`<id>-<version>.worker-image.json`, parsed). Refused (a `VerifierError`)
   * unless the record names that image and the same build inputs as the package now.
   */
  reuse?: { imageRef: string; record: unknown };
};

export type VerifyOutcome = {
  report: VerifyReport;
  /** The canonical JSON of the report: the bytes behind `reportHash`. */
  reportJson: string;
  reportHash: `0x${string}`;
  /** The worker image built here (to allow and to run), or null. */
  workerImage: string | null;
};

const FINDING_ORDER: FindingKind[] = ["reads-outside-in", "network", "obfuscated-code", "secrets"];

/** "reads a .env file, attempts network" from the findings. */
export function describeFindings(findings: readonly Finding[]): string[] {
  const phrases: string[] = [];
  for (const kind of FINDING_ORDER) {
    const of = findings.filter((f) => f.kind === kind);
    if (of.length === 0) continue;
    if (kind === "reads-outside-in") phrases.push(of.some((f) => f.rule === "dotenv-file") ? "reads a .env file" : "reads files outside /in");
    if (kind === "network") phrases.push("attempts network");
    if (kind === "obfuscated-code") phrases.push("contains obfuscated code");
    if (kind === "secrets") phrases.push("contains a secret");
  }
  return phrases;
}

/**
 * The exact bytes of the package's `manifest.json`: a regular file (never a link, a FIFO or a
 * device: opened with `O_NOFOLLOW | O_NONBLOCK` and checked on the open handle), 64 KB at most.
 * Everything that reads a package's manifest goes through here (the CLI too).
 */
export async function readPackageManifest(dir: string): Promise<Uint8Array> {
  let handle;
  try {
    handle = await open(join(dir, "manifest.json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    throw new ContextError("the package has no manifest.json (a plain file)");
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new ContextError("the package has no manifest.json (a plain file)");
    if (info.size > MANIFEST_MAX_BYTES) throw new ContextError("manifest.json is larger than 64 KB");
    const bytes = new Uint8Array(MANIFEST_MAX_BYTES + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead > MANIFEST_MAX_BYTES) throw new ContextError("manifest.json is larger than 64 KB");
    return bytes.slice(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** `{name, version}` of a package's manifest (read as above), or null; never echoes the file. */
export async function readPackageId(dir: string): Promise<{ name: string; version: string } | null> {
  try {
    const json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await readPackageManifest(dir))) as { name?: unknown; version?: unknown } | null;
    return typeof json?.name === "string" && typeof json.version === "string" ? { name: json.name, version: json.version } : null;
  } catch {
    return null;
  }
}

/**
 * Files of the staged copy that are build or tool settings, never source: removed from the build
 * context (so no ignore file of the package applies to the build, and no gitleaks setting of the
 * package applies to the scan).
 */
const SETTINGS_FILE = /(?:^|\/)(?:Dockerfile|[^/]*\.dockerignore|\.dockerignore|\.gitleaks\.toml|\.gitleaksignore)$/;
/**
 * The package's registry and machine documents, never worker code: the manifest (it names the
 * image, so an image holding it could never match it) and `machine/` (the operator's gate and
 * compose settings, which pin the image). Removed from the build context, like the settings files.
 */
const NOT_IN_IMAGE = /^(?:manifest\.json|machine\/.+)$/;


function checkManifest(bytes: Uint8Array): { manifest: SkillManifest | null; check: CheckResult } {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return { manifest: null, check: { ok: false, problems: ["manifest.json is not UTF-8 JSON"] } };
  }
  const parsed = SkillManifestSchema.safeParse(json);
  if (!parsed.success) return { manifest: null, check: { ok: false, problems: parsed.error.issues.slice(0, 10).map((i) => `${i.path.join(".") || "manifest"}: ${i.message}`) } };
  if (parsed.data.runtime !== "sealed") return { manifest: parsed.data, check: { ok: false, problems: ["only sealed skills are verified here (runtime: sealed)"] } };
  // I4, again (the schema runs it too): a name that talks to the agent, or a media type outside the sdk's table, rejects the package.
  const names = [...checkSkillManifestNames(parsed.data), ...checkSkillManifestMediaTypes(parsed.data)];
  if (names.length > 0) return { manifest: parsed.data, check: { ok: false, problems: names.slice(0, 10) } };
  // The CLI's generator is the last word (I4): what skill_add would refuse (inputs or outputs that
  // share a name, so no one-to-one neutral names) is rejected here too. Its messages quote no name.
  try {
    skillMdFor(bytes, "verified");
  } catch (error) {
    return { manifest: parsed.data, check: { ok: false, problems: [error instanceof Error ? error.message.replace(/^the manifest is refused: /, "") : "the SKILL.md generator refuses it"] } };
  }
  return { manifest: parsed.data, check: { ok: true, problems: [] } };
}

const PLACEHOLDER_IMAGE = /\.invalid\/|@sha256:0{64}$/;

function manifestImageCheck(manifest: SkillManifest | null, workerImage: string | null): VerifyReport["checks"]["fingerprints"]["manifestImage"] {
  if (manifest === null || manifest.runtime !== "sealed") return "not-sealed";
  if (PLACEHOLDER_IMAGE.test(manifest.image)) return "placeholder";
  if (workerImage === null || !workerImage.includes("@sha256:")) return "not-built";
  return manifest.image === workerImage ? "matches" : "differs";
}

function sortEvidence(findings: Finding[]): Finding[] {
  return [...findings].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0)));
}

export async function verifySkillPackage(input: VerifyInput, deps: VerifyDeps): Promise<VerifyOutcome> {
  const manifestBytes = await readPackageManifest(input.packageDir);
  const manifestHash = manifestHashOf(manifestBytes);
  const { manifest, check: manifestCheck } = checkManifest(manifestBytes);
  let packageHash: `0x${string}`;
  try {
    packageHash = packageHashOf(manifestBytes);
  } catch {
    // A manifest the generator refuses has no package: hash the manifest alone, in the same format.
    packageHash = sha256Hex(canonicalJson({ format: PACKAGE_FORMAT, manifest: new TextDecoder().decode(manifestBytes), skillMd: null }));
  }

  const work = await mkdtemp(join(tmpdir(), "verifier-"));
  try {
    // 1. Our copy of the package, and its Dockerfile (the package's, checked, or our template).
    const contextDir = join(work, "context");
    let contextCheck: VerifyReport["checks"]["context"];
    try {
      const staged = await stageContext(input.packageDir, contextDir);
      contextCheck = { ok: staged.problems.length === 0, problems: staged.problems.slice(0, 10), files: staged.files.length, bytes: staged.totalBytes };
    } catch (error) {
      if (!(error instanceof ContextError)) throw error;
      contextCheck = { ok: false, problems: [error.message], files: 0, bytes: 0 };
    }

    let templateCheck: VerifyReport["checks"]["template"] = { ok: false, problems: ["the package was not copied"], dockerfile: "none", network: "none", aptPackages: [], modes: {} };
    // Our test plan, and the worker's commands per mode (ours when the plan names them).
    const plan: TestPlan | null = manifest === null ? null : ((await readPlan(manifest.name, deps.plansDir)) ?? derivePlan(manifest));
    const supervisor = await readFile(deps.supervisorPath ?? defaultSupervisorPath());
    const supervisorSha256 = createHash("sha256").update(supervisor).digest("hex");
    let visible: string[] = [];
    const dockerfileDir = join(work, "dockerfile");
    const dockerfilePath = join(dockerfileDir, "Dockerfile");
    let dockerfileText = "";
    if (contextCheck.files > 0) {
      // The package's Dockerfile and .dockerignore, or our template's.
      const own = await readFile(join(contextDir, "Dockerfile"), "utf8").catch(() => null);
      const template = own === null ? await readTemplate() : null;
      const prepared = prepareDockerfile(own ?? (template as { dockerfile: string }).dockerfile);
      // The commands the supervisor runs per mode: our plan's, else the package's exec-form ENTRYPOINT + CMD as `run`.
      const fromImage = [...(prepared.entrypoint ?? []), ...(prepared.cmd ?? [])];
      const modes: Record<string, string[]> = plan?.modes ?? (fromImage.length > 0 ? { run: fromImage } : {});
      const problems = [...prepared.problems];
      if (prepared.ok) problems.push(...checkWorkerCommands(modes).map((p) => `worker command: ${p}`));
      if (prepared.ok && plan !== null && !Object.hasOwn(modes, plan.mode)) problems.push(`worker command: the test mode ${plan.mode} has no command`);
      templateCheck = { ok: problems.length === 0, problems: problems.slice(0, 10), dockerfile: own === null ? "verifier-template" : "package", network: prepared.network, aptPackages: prepared.aptPackages, modes };
      dockerfileText = prepared.text;
      await mkdir(dockerfileDir);
      // The image built = the creator's checked stages, then our wrapper stage (the supervisor as entry point).
      await writeFile(dockerfilePath, templateCheck.ok ? `${dockerfileText}${workerWrapperStage(prepared.finalStage, modes)}` : dockerfileText);
      const ignoreText = template !== null ? template.dockerignore : await readFile(join(contextDir, ".dockerignore"), "utf8").catch(() => "");
      const ignore = parseDockerignore(ignoreText);

      // The build context is exactly the files the rules analyse: every ignored file and every
      // settings file is removed from our copy, and no ignore file is left for Docker to read.
      const all = (await readdir(contextDir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile());
      for (const entry of all) {
        const path = join(entry.parentPath, entry.name).slice(contextDir.length + 1).split("\\").join("/");
        if (isIgnored(ignore, path) || SETTINGS_FILE.test(path) || NOT_IN_IMAGE.test(path)) await rm(join(contextDir, path), { force: true });
        else visible.push(path);
      }
      visible.sort();
    }

    // 2. The rules, on every file of the build context and on the Dockerfile that is built.
    const findings: Finding[] = [];
    if (dockerfileText !== "") findings.push(...analyseText("Dockerfile", dockerfileText));
    for (const path of visible) {
      const bytes = await readFile(join(contextDir, path));
      if (bytes.length > TEXT_MAX_BYTES) {
        findings.push({ kind: "obfuscated-code", source: "rules", rule: "too-large-to-analyse", file: path, line: 0, excerpt: `${bytes.length} bytes: larger than the ${TEXT_MAX_BYTES} bytes the rules read` });
        continue;
      }
      // A real media file (extension and magic bytes) holds no code: only the secret scan reads it.
      if (isMediaFile(path, bytes)) continue;
      if (bytes.includes(0)) {
        findings.push({ kind: "obfuscated-code", source: "rules", rule: "binary-content", file: path, line: 0, excerpt: "binary bytes (NUL) in a file that is not a known media file" });
      }
      const text = bytes.toString("utf8");
      findings.push(...analyseText(path, text), ...analysePackageJson(path, text), ...scanSecrets(path, text).findings);
    }
    if (deps.secretScanner !== null && visible.length > 0) {
      const visibleSet = new Set(visible);
      for (const leak of await deps.secretScanner.scan(contextDir)) {
        if (!visibleSet.has(leak.file) || isDemoFakeValue(leak.secret)) continue;
        if (findings.some((f) => f.kind === "secrets" && f.file === leak.file && f.line === leak.line)) continue;
        findings.push({ kind: "secrets", source: "secrets", rule: `${deps.secretScanner.name}:${leak.rule}`.slice(0, 60), file: leak.file, line: leak.line, excerpt: `${leak.rule} (value not shown)`.slice(0, 120) });
      }
    }

    // 3. The build from source (only for a package that passed the checks so far).
    const buildProblems: string[] = [];
    let workerImage: string | null = null;
    let workerDigest: string | null = null;
    let pushed = false;
    let buildInputs: BuildInputs | null = null;
    const canBuild = manifestCheck.ok && templateCheck.ok && contextCheck.ok && manifest !== null;
    if (canBuild) {
      // What this build is made of: the Dockerfile built, the context's files, the supervisor, the network.
      buildInputs = await buildInputsOf({ contextDir, files: visible, dockerfile: await readFile(dockerfilePath, "utf8"), supervisorSha256, network: templateCheck.network });
      if (input.reuse !== undefined) {
        // The image our dry run built from these exact inputs and pushed (decision A6): never rebuilt.
        const problems = reuseProblems({ imageRef: input.reuse.imageRef, record: input.reuse.record, pushRepository: deps.pushRepository, skill: manifest.name, version: manifest.version, buildInputs });
        if (problems.length === 0) {
          let labels: Record<string, string>;
          try {
            ({ labels } = await deps.builder.readPinned(input.reuse.imageRef));
          } catch (error) {
            throw new VerifierError(`refused to reuse --worker-image: ${error instanceof Error ? error.message : "docker error"}`);
          }
          if (labels[BUILD_INPUTS_LABEL] !== buildInputs.hash) problems.push("the image does not carry this package's build inputs (it was not built here from this package)");
        }
        if (problems.length > 0) throw new VerifierError(`refused to reuse --worker-image: ${problems.join("; ")}`);
        workerImage = input.reuse.imageRef;
        workerDigest = input.reuse.imageRef.slice(input.reuse.imageRef.indexOf("@sha256:") + 8);
        pushed = true;
      } else {
        // The supervisor alone in a build context of ours (never in the creator's context).
        const supervisorDir = join(work, "supervisor");
        await mkdir(supervisorDir);
        await writeFile(join(supervisorDir, "supervisor.ts"), supervisor);
        try {
          const built = await deps.builder.build({
            contextDir,
            dockerfile: dockerfilePath,
            network: templateCheck.network,
            tag: `${BRAND.name}-verifier/${manifest.name}:${manifest.version}`,
            pushRepository: deps.pushRepository,
            contexts: { [SUPERVISOR_CONTEXT]: supervisorDir },
            labels: { [BUILD_INPUTS_LABEL]: buildInputs.hash },
          });
          workerImage = built.imageRef;
          workerDigest = built.digest;
          pushed = built.pushed;
        } catch (error) {
          if (!(error instanceof DockerError)) throw new VerifierError(`the build could not be started: ${error instanceof Error ? error.message : "docker error"}`);
          buildProblems.push(error.message);
        }
      }
    } else {
      buildProblems.push("not built: the package was refused before the build");
    }

    // 4. The network-less run of the image built here.
    let run: VerifyReport["checks"]["run"] = { ok: false, skipped: true, exitCode: null, timedOut: false, networkAttempts: 0, outputs: [], problems: ["not run: no image"] };
    if (workerImage !== null && manifest !== null) {
      const command = plan === null ? undefined : templateCheck.modes[plan.mode];
      if (plan === null || command === undefined) {
        run = { ...run, problems: ["no test input can be made for this tool's inputs"] };
      } else {
        let outcome;
        try {
          outcome = await runTestPlan({ plan, command, imageRef: workerImage, sandbox: deps.sandbox, inputs: deps.inputs, ...(deps.runTimeoutMs ? { timeoutMs: deps.runTimeoutMs } : {}) });
        } catch (error) {
          if (error instanceof DockerError) {
            outcome = { ok: false, exitCode: null, timedOut: false, outputs: [], networkAttempts: 0, problems: [error.message] };
          } else {
            throw new VerifierError(`the test run could not be prepared: ${error instanceof Error ? error.message : "error"}`);
          }
        }
        run = { ...outcome, skipped: false };
        if (outcome.networkAttempts > 0) {
          findings.push({ kind: "network", source: "run", rule: "connection-attempt", file: "run", line: 0, excerpt: `${outcome.networkAttempts} connection attempt(s) seen in the worker's output; none could succeed (no network)` });
        }
      }
    }

    // 5. Fingerprints (I13).
    let composeHash: `0x${string}` | null = null;
    let imageId: `0x${string}` | null = null;
    const fingerprintProblems: string[] = [];
    if (workerImage !== null && deps.machineTemplate !== null) {
      if (pushed) ({ composeHash, imageId } = machineImageId(deps.machineTemplate, workerImage));
      else fingerprintProblems.push("imageId not computed: the image was not pushed to a registry");
    } else if (workerImage !== null) {
      fingerprintProblems.push("imageId not computed: no machine template configured");
    }
    const manifestImage = manifestImageCheck(manifest, pushed ? workerImage : null);
    if (manifestImage === "differs") fingerprintProblems.push("the manifest's image is not the image built from source (I13)");
    const published = input.published;
    const imageIdMatches = published === null ? null : imageId !== null && imageId === published.imageId.toLowerCase();
    const packageHashMatches = published === null ? null : packageHash === published.packageHash.toLowerCase();
    if (imageIdMatches === false) fingerprintProblems.push("the published imageId differs from the one built from source (I13)");
    if (packageHashMatches === false) fingerprintProblems.push("the published packageHash differs from the measured one (I13)");

    // 6. The status.
    const kinds = FINDING_ORDER.filter((k) => findings.some((f) => f.kind === k));
    const rejections: string[] = [];
    if (!manifestCheck.ok) rejections.push(`the manifest is refused (${manifestCheck.problems[0]})`);
    else if (!contextCheck.ok) rejections.push(`the package is refused (${contextCheck.problems[0]})`);
    else if (!templateCheck.ok) rejections.push(`the Dockerfile does not follow the template (${templateCheck.problems[0]})`);
    else if (buildProblems.length > 0) rejections.push(`the build from source failed (${buildProblems[0]})`);
    else if (!run.ok) rejections.push(`the network-less run failed (${run.problems[0]})`);
    if (imageIdMatches === false || packageHashMatches === false || manifestImage === "differs") {
      rejections.push(fingerprintProblems.find((p) => p.includes("I13")) ?? "fingerprints differ (I13)");
    }
    const status: SkillStatusVerdict = rejections.length > 0 ? "rejected" : kinds.length > 0 ? "flagged" : "verified";
    const demo = manifest !== null && deps.demoSkills.has(manifest.name) ? " (demo, harmless)" : "";
    const summary =
      status === "verified" ? "verified" : status === "flagged" ? `flagged: ${describeFindings(findings).join(", ")}${demo}` : `rejected: ${rejections.join("; ")}`;

    const evidence = sortEvidence(findings);
    const report: VerifyReport = {
      v: 1,
      type: "skill-verification",
      skill: manifest?.name ?? null,
      version: manifest?.version ?? null,
      manifestHash,
      status,
      summary,
      findings: kinds,
      checks: {
        manifest: manifestCheck,
        template: templateCheck,
        context: contextCheck,
        build: { ok: buildProblems.length === 0 && workerImage !== null, problems: buildProblems },
        run,
        fingerprints: { compared: published !== null, imageIdMatches, packageHashMatches, manifestImage, problems: fingerprintProblems },
      },
      measured: { workerImage, workerDigest, composeHash, imageId, packageHash, supervisorSha256, buildInputs },
      published,
      evidence: evidence.slice(0, MAX_EVIDENCE),
      evidenceOmitted: Math.max(0, evidence.length - MAX_EVIDENCE),
      verifier: { name: `${BRAND.name}-verifier`, version: VERIFIER_VERSION, rules: RULES_VERSION },
    };
    return { report, reportJson: canonicalJson(report), reportHash: reportHashOf(report), workerImage };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
