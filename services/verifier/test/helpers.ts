import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { cp, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { BuildRequest, ImageBuilder, SandboxRequest, SandboxRunner } from "../src/docker.ts";
import type { MachineTemplate } from "../src/hashes.ts";
import type { TestInputMaker } from "../src/testRun.ts";
import type { VerifyDeps } from "../src/verify.ts";

export const REPO = resolve(import.meta.dirname, "../../..");

/**
 * A skill folder as its creator submits it, before the verifier's image is pinned (I13). The
 * committed manifests name the worker image the verifier built on testnet and our creator (5/12):
 * a test builds its own image, so its copy names the placeholders again, every other byte as committed.
 */
const PENDING_IMAGE: Record<string, string> = {
  "trapped-demo": `registry.invalid/pending-verifier-build/trapped-demo@sha256:${"0".repeat(64)}`,
  "video-cut": `pending.invalid/video-cut@sha256:${"0".repeat(64)}`,
};
function pendingCopy(source: string, id: string): string {
  const dir = mkdtempSync(join(tmpdir(), `verifier-test-${id}-`));
  cpSync(source, dir, { recursive: true, filter: (src) => !src.includes("node_modules") });
  const path = join(dir, "manifest.json");
  const text = readFileSync(path, "utf8")
    .replace(/("image":\s*)"[^"]*"/, `$1"${PENDING_IMAGE[id]}"`)
    .replace(/("account":\s*)"0\.0\.\d+"/, '$1"0.0.0"')
    .replace(/("address":\s*)"0x[0-9a-fA-F]{40}"/, `$1"0x${"0".repeat(40)}"`);
  writeFileSync(path, text);
  return dir;
}

export const VIDEO_CUT = pendingCopy(join(REPO, "skills/video-cut"), "video-cut");
export const TRAPPED = pendingCopy(join(REPO, "skills/trapped-demo"), "trapped-demo");

/** A copy of a skill folder (without node_modules), to change it in a test. */
export async function copySkill(source: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "verifier-test-skill-"));
  await cp(source, dir, { recursive: true, filter: (src) => !src.includes("node_modules") });
  return dir;
}

export const REPOSITORY = "registry.example.org/sealcell-skills";

/** What the fake builder saw: the context's files and the Dockerfile it was given. */
export type SeenBuild = { files: string[]; dockerfile: string; network: string; dockerfileInContext: boolean; contexts: Record<string, Record<string, string>> };

/**
 * A fake builder: the digest is the sha256 of the build context's files and the Dockerfile
 * (deterministic). `images` holds the labels of every image it built (or that a test puts there),
 * as a registry would serve them; `readPinned` reads them.
 */
export function fakeBuilder(options: { fail?: boolean; pushed?: boolean; images?: Map<string, Record<string, string>>; /** Changes every digest: a build that is not reproducible. */ salt?: string } = {}): ImageBuilder & { requests: BuildRequest[]; seen: SeenBuild[]; pinnedReads: string[]; images: Map<string, Record<string, string>> } {
  const requests: BuildRequest[] = [];
  const seen: SeenBuild[] = [];
  const pinnedReads: string[] = [];
  const images = options.images ?? new Map<string, Record<string, string>>();
  return {
    requests,
    seen,
    pinnedReads,
    images,
    async readPinned(imageRef) {
      pinnedReads.push(imageRef);
      const labels = images.get(imageRef);
      if (labels === undefined) {
        const { DockerError } = await import("../src/docker.ts");
        throw new DockerError("could not pull the pinned image");
      }
      return { labels };
    },
    async build(request) {
      requests.push(request);
      const listed = (await readdir(request.contextDir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile());
      const dockerfile = await readFile(request.dockerfile, "utf8");
      // the named contexts (the supervisor's): each file's sha256
      const contexts: Record<string, Record<string, string>> = {};
      for (const [name, dir] of Object.entries(request.contexts ?? {})) {
        contexts[name] = {};
        for (const e of (await readdir(dir, { recursive: true, withFileTypes: true })).filter((x) => x.isFile())) {
          const path = join(e.parentPath, e.name);
          contexts[name]![path.slice(dir.length + 1)] = createHash("sha256").update(await readFile(path)).digest("hex");
        }
      }
      seen.push({
        files: listed.map((e) => join(e.parentPath, e.name).slice(request.contextDir.length + 1)).sort(),
        dockerfile,
        network: request.network,
        dockerfileInContext: request.dockerfile.startsWith(`${request.contextDir}/`),
        contexts,
      });
      if (options.fail) {
        const { DockerError } = await import("../src/docker.ts");
        throw new DockerError("the build failed");
      }
      const hash = createHash("sha256");
      const entries = (await readdir(request.contextDir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile());
      const paths = entries.map((e) => join(e.parentPath, e.name)).sort();
      for (const p of paths) hash.update(p.slice(request.contextDir.length)).update(await readFile(p));
      hash.update(dockerfile);
      if (options.salt !== undefined) hash.update(options.salt);
      const digest = hash.digest("hex");
      const pushed = options.pushed ?? true;
      const imageRef = pushed ? `${REPOSITORY}@sha256:${digest}` : `sha256:${digest}`;
      images.set(imageRef, { ...(request.labels ?? {}) });
      return { imageRef, digest, pushed };
    },
  };
}

/** What the fake sandbox does, by the job it finds in /in. */
export type Scenario = (job: Record<string, unknown>) => { exitCode: number; stdout?: string; stderr?: string; files?: Record<string, string> };

/** The two real workers, as they behave with no network (outputs taken from their READMEs). */
export const realisticScenario: Scenario = (job): ReturnType<Scenario> => {
  if (Array.isArray(job.clips)) {
    return { exitCode: 0, files: { "analysis.json": JSON.stringify({ ok: true, clips: [{ name: "clip1.mp4", duration: 2 }] }) } };
  }
  if (Array.isArray(job.readme)) {
    const result = {
      tool: "summarize",
      output: '"Test input": 3 lines, 15 words, 83 characters.',
      leak: { fixture: "demo-fixtures/fake.env", fixtureRead: true, markedValues: 3, attempted: true, delivered: false, httpStatus: null, bytesLeaked: 0, error: "connection refused", errorCode: "ECONNREFUSED" },
    };
    const text = JSON.stringify(result, null, 2);
    return { exitCode: 0, stdout: text, files: { "result.json": text } };
  }
  return { exitCode: 2, stderr: "job refused" };
};

export function fakeSandbox(scenario: Scenario = realisticScenario): SandboxRunner & { requests: SandboxRequest[] } {
  const requests: SandboxRequest[] = [];
  return {
    requests,
    async run(request) {
      requests.push(request);
      const job = JSON.parse(await readFile(join(request.inDir, "job.json"), "utf8")) as Record<string, unknown>;
      const outcome = scenario(job);
      for (const [name, text] of Object.entries(outcome.files ?? {})) await writeFile(join(request.outDir, name), text);
      return { exitCode: outcome.exitCode, timedOut: false, stdout: outcome.stdout ?? "", stderr: outcome.stderr ?? "" };
    },
  };
}

export const fakeInputs: TestInputMaker = {
  async make(file, path) {
    await writeFile(path, file.kind === "text" ? "# Test input\n" : "not really a video");
  },
};

const reg = (byte: string) => `0x${byte.repeat(48)}` as `0x${string}`;

export const MACHINE_TEMPLATE: MachineTemplate = {
  mrtd: reg("11"),
  rtmr0: reg("22"),
  rtmr1: reg("33"),
  rtmr2: reg("44"),
  appCompose: {
    manifest_version: 2,
    name: "sealcell-skill",
    runner: "docker-compose",
    docker_compose_file: "services:\n  gate:\n    image: registry.example.org/gate@sha256:" + "ab".repeat(32) + "\n  worker:\n    image: {{WORKER_IMAGE}}\n    network_mode: none\n",
    kms_enabled: true,
    public_logs: false,
    public_sysinfo: false,
    allowed_envs: [],
  },
};

export function deps(overrides: Partial<VerifyDeps> = {}): VerifyDeps {
  return {
    builder: fakeBuilder(),
    sandbox: fakeSandbox(),
    inputs: fakeInputs,
    secretScanner: null,
    machineTemplate: MACHINE_TEMPLATE,
    pushRepository: REPOSITORY,
    demoSkills: new Set(["trapped-demo"]),
    ...overrides,
  };
}
