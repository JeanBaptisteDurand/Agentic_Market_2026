/**
 * The checks a skill package must pass before it is sent to us, run offline: the same code the
 * verifier, `skill_add` and the skill machine run (imported, never copied), with Docker faked.
 *
 * - the manifest: the sdk's `SkillManifestSchema` (spec S5 § 1), sealed;
 * - the generated `SKILL.md`: the CLI's generator, through the verifier (`skillMdFor`); the
 *   summary is the only free text of the creator in it, and the names (id, tool, inputs,
 *   outputs) are the only other words of the creator: `test/names.ts` checks them (I4), which
 *   the shared schemas do not do yet;
 * - the gate config: `loadSkill` of the skill base (it must agree with the manifest);
 * - the compose example: the skill machine compose and its checks (I3, I13, I14), with fake
 *   registry addresses and image digests in place of the TODOs;
 * - the verification: `verifySkillPackage` of the verifier, whole (our copy of the package, the
 *   Dockerfile rules and its regenerated copy, the build context, the rule analysis, the status),
 *   with a fake image builder and a **host sandbox**: the worker's command runs with this
 *   machine's `node`, from the verifier's build context (what the image would hold), on the
 *   verifier's own test inputs. It is not network-less here, and Docker's own build is not run:
 *   the verifier's dry run (with Docker) does both; docs/creators.md says how.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { BRAND, SkillManifestSchema, type SkillManifest } from "@am/sdk";
import { loadSkill, type GateConfig } from "@am/skill-base";
import { skillMachineCompose, type BuiltSkillCompose } from "@am/skill-base/compose";
import { checkDockerfile, hostInputMaker, skillMdFor, verifySkillPackage, type ImageBuilder, type SandboxRunner, type VerifyOutcome } from "@am/verifier";
import { namesProblems } from "./names.ts";

/** This package's folder (the template, or the skill copied from it). */
export const PACKAGE_DIR = resolve(import.meta.dirname, "..");

export type SealedManifest = Extract<SkillManifest, { runtime: "sealed" }>;

export async function readManifestBytes(dir: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(join(dir, "manifest.json")));
}

/** The manifest's problems for the shared validator (empty: accepted). */
export function manifestProblems(bytes: Uint8Array): string[] {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return ["manifest.json is not UTF-8 JSON"];
  }
  const parsed = SkillManifestSchema.safeParse(json);
  if (!parsed.success) return parsed.error.issues.map((i) => `${i.path.join(".") || "manifest"}: ${i.message}`);
  return parsed.data.runtime === "sealed" ? [] : ["runtime: only sealed skills are published"];
}

/** The names of the manifest that would carry instruction or secret words into `SKILL.md` (empty: accepted). */
export function manifestNamesProblems(bytes: Uint8Array): string[] {
  return namesProblems(sealedManifest(bytes));
}

export function sealedManifest(bytes: Uint8Array): SealedManifest {
  const manifest = SkillManifestSchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
  if (manifest.runtime !== "sealed") throw new Error("not a sealed skill");
  return manifest;
}

/** The SKILL.md a workstation installs for this manifest (`skill_add`), verified and flagged. */
export function generatedSkillMd(bytes: Uint8Array): { verified: string; flagged: string } {
  return { verified: skillMdFor(bytes, "verified"), flagged: skillMdFor(bytes, "flagged") };
}

export async function readGateConfig(dir: string): Promise<unknown> {
  return JSON.parse(await readFile(join(dir, "machine", "gate.json"), "utf8"));
}

/** The gate config, read with the manifest as the skill base reads them at boot. */
export async function loadGate(dir: string, bytes: Uint8Array): Promise<GateConfig> {
  return loadSkill(await readGateConfig(dir), bytes).config;
}

const FAKE_DIGEST = (name: string) => `registry.example.org/${name}@sha256:${"ab".repeat(32)}`;
/** The template's image before publication; once the verifier has built the worker, the manifest names it (runbook § 8, step 2). */
const PLACEHOLDER_IMAGE = /^pending\.invalid\//;
/** The worker image the published manifest names, or null while it still holds the template's placeholder. */
const publishedImage = (image: string): string | null => (PLACEHOLDER_IMAGE.test(image) ? null : image);

/** The compose example as an operator fills it in, with fake addresses and digests for the TODOs. */
export async function composeOfExample(dir: string, bytes: Uint8Array): Promise<{ example: Record<string, unknown>; built: BuiltSkillCompose }> {
  const example = JSON.parse(await readFile(join(dir, "machine", "compose.example.json"), "utf8")) as Record<string, unknown>;
  const id = sealedManifest(bytes).name;
  const filled = { ...example } as Record<string, unknown>;
  const fakes: Record<string, string> = {
    enclaveRegistry: "0x00000000000000000000000000000000006b1a01",
    skillRegistry: "0x00000000000000000000000000000000006b1a02",
    gateImage: FAKE_DIGEST(`${BRAND.name}-skill-gate`),
    // a published manifest names its worker image: the machine runs exactly that one (I13)
    workerImage: publishedImage(sealedManifest(bytes).image) ?? FAKE_DIGEST(`${id}-worker`),
  };
  for (const [key, value] of Object.entries(fakes)) if (typeof filled[key] === "string" && /todo/i.test(filled[key] as string)) filled[key] = value;
  const { manifest: _path, ...settings } = filled;
  const built = skillMachineCompose({ ...(settings as Omit<Parameters<typeof skillMachineCompose>[0], "gateConfig" | "manifestBytes">), gateConfig: await readGateConfig(dir), manifestBytes: bytes });
  return { example, built };
}

export async function dockerfileProblems(dir: string): Promise<string[]> {
  return checkDockerfile(await readFile(join(dir, "Dockerfile"), "utf8")).problems;
}

/** A fake image builder: a digest from the build context's files and the Dockerfile; remembers the context. */
function fakeBuilder(published: string | null = null): ImageBuilder & { contexts: string[] } {
  const contexts: string[] = [];
  return {
    contexts,
    async build(request) {
      contexts.push(request.contextDir);
      // once published, the offline check stands for the build that gave the manifest's image (the real one ran on Docker)
      if (published) return { imageRef: published, digest: published.slice(published.indexOf("@sha256:") + 8), pushed: true };
      const hash = createHash("sha256");
      const files = (await readdir(request.contextDir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile());
      for (const path of files.map((e) => join(e.parentPath, e.name)).sort()) hash.update(path.slice(request.contextDir.length)).update(await readFile(path));
      hash.update(await readFile(request.dockerfile));
      const digest = hash.digest("hex");
      return { imageRef: `${request.pushRepository ?? "local"}@sha256:${digest}`, digest, pushed: request.pushRepository !== null };
    },
    async readPinned() {
      throw new Error("the offline check never reuses an image");
    },
  };
}

/**
 * Runs the worker's command on this machine: `node` is this `node`, `/app/...` the verifier's
 * build context (the files the image would hold), `/in` and `/out` the test run's folders.
 */
function hostSandbox(contextOf: () => string | undefined): SandboxRunner & { commands: string[][] } {
  const commands: string[][] = [];
  return {
    commands,
    async run(request) {
      commands.push(request.command);
      const app = contextOf();
      if (app === undefined) throw new Error("no build context");
      const [program, ...args] = request.command;
      if (program !== "node") return { exitCode: 127, timedOut: false, stdout: "", stderr: "the offline check runs node commands only" };
      const mapped = args.map((a) =>
        a === "/in" || a.startsWith("/in/") ? request.inDir + a.slice(3) : a === "/out" || a.startsWith("/out/") ? request.outDir + a.slice(4) : a === "/app" || a.startsWith("/app/") ? app + a.slice(4) : a,
      );
      return await new Promise((done) => {
        execFile(process.execPath, mapped, { cwd: app, env: { PATH: process.env.PATH ?? "", NODE_ENV: "production" }, timeout: request.timeoutMs, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
          const failure = error as (Error & { code?: unknown; killed?: boolean }) | null;
          const exitCode = failure === null ? 0 : typeof failure.code === "number" ? failure.code : null;
          done({ exitCode, timedOut: failure?.killed === true, stdout: String(stdout), stderr: String(stderr) });
        });
      });
    },
  };
}

/** The verifier on this package, Docker faked, the worker run on this machine. */
export async function verifyOffline(dir: string): Promise<VerifyOutcome & { commands: string[][] }> {
  // an unreadable or refused manifest is the verifier's to reject: the check then builds as before the publication
  let published: string | null = null;
  try {
    published = publishedImage(sealedManifest(await readManifestBytes(dir)).image);
  } catch {
    published = null;
  }
  const builder = fakeBuilder(published);
  const sandbox = hostSandbox(() => builder.contexts.at(-1));
  const outcome = await verifySkillPackage(
    { packageDir: dir, published: null },
    {
      builder,
      sandbox,
      inputs: hostInputMaker(),
      secretScanner: null,
      machineTemplate: null,
      pushRepository: published ? published.slice(0, published.indexOf("@")) : "registry.example.org/skills",
      demoSkills: new Set(),
      runTimeoutMs: 30_000,
    },
  );
  return { ...outcome, commands: sandbox.commands };
}
