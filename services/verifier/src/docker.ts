/**
 * Docker behind two interfaces: the build from source, and the run without network.
 *
 * Safety (spec S5 § 8, the lane's security focus):
 * - `docker` is started with `execFile` and an argument array: no shell, and every argument is
 *   ours (temporary folders we created, a tag we chose, a digest we read back and re-checked).
 *   Nothing from the creator's package reaches the command line.
 * - The build reads our copy of the package (`context.ts`), never the creator's folder, and
 *   never pulls a creator's image: the result is the image built here. The Dockerfile it builds
 *   is the one the verifier regenerated (`template.ts`), kept **outside** the context (so no
 *   `<Dockerfile>.dockerignore` of the package can apply), and the build's network is `none`
 *   unless that Dockerfile has an allowed apt step (every other `RUN` says `--network=none`).
 * - The run: `--network none`, read-only root, every capability dropped, no new privileges,
 *   user 10001 whatever the image says, limits on processes, memory, CPU, file size and time;
 *   `/in` read-only and `/out` are the only mounts (two temporary folders of ours), and `/out`
 *   is watched while the worker runs: past the cap, the container is killed. The Docker socket
 *   and host folders are never mounted.
 */
import { execFile } from "node:child_process";
import { lstat, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type BuildRequest = {
  /** Our staged copy of the package. */
  contextDir: string;
  /** The Dockerfile the verifier regenerated, outside `contextDir`. */
  dockerfile: string;
  /** The build's network: "default" only for an allowed apt step (`template.ts`). */
  network: "none" | "default";
  /** A tag of ours: `<prefix>/<skill>:<version>`. */
  tag: string;
  /** Push to this registry repository (`ghcr.io/org/skills`) after the build; null = local only. */
  pushRepository: string | null;
  /** Named build contexts of ours (`--build-context name=dir`): the supervisor for the wrapper stage. */
  contexts?: Record<string, string>;
  /** Image labels of ours (`--label key=value`): the hash of the build inputs. */
  labels?: Record<string, string>;
};

export type BuiltImage = { imageRef: string; digest: string; pushed: boolean };

export interface ImageBuilder {
  build(request: BuildRequest): Promise<BuiltImage>;
  /**
   * The labels of an image pinned in a registry (`repo@sha256:<digest>`): read from the local
   * image store, else pulled by digest (content-addressed: the bytes are the ones pushed).
   */
  readPinned(imageRef: string): Promise<{ labels: Record<string, string> }>;
}

export type SandboxRequest = {
  /** The image built here (`sha256:<id>` or `repo@sha256:<digest>`). */
  imageRef: string;
  inDir: string;
  outDir: string;
  /**
   * The command to run (argv; `--entrypoint` is its first word): the same command the supervisor
   * runs for that mode in the skill machine, run directly as 10001 for the test.
   */
  command: string[];
  timeoutMs: number;
};

export type SandboxResult = { exitCode: number | null; timedOut: boolean; stdout: string; stderr: string; /** The worker wrote past the cap of /out and was killed. */ outputExceeded?: boolean };

/** The worker's user in the test run (the template's and the skill machine's). */
export const WORKER_USER = "10001:10001";
/** What the worker may write to /out in the test run: total, per file, and number of files. */
export const OUT_LIMITS = { totalBytes: 512 * 1024 * 1024, fileBytes: 256 * 1024 * 1024, files: 1000 } as const;

/** The size and number of files under a folder (links and special files counted as files of size 0). */
export async function folderUsage(dir: string): Promise<{ bytes: number; files: number }> {
  let bytes = 0;
  let files = 0;
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    files += 1;
    if (entry.isFile()) bytes += (await lstat(join(entry.parentPath, entry.name)).catch(() => ({ size: 0 }))).size;
  }
  return { bytes, files };
}

export interface SandboxRunner {
  run(request: SandboxRequest): Promise<SandboxResult>;
}

export class DockerError extends Error {
  override name = "DockerError";
}

const TAG = /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const REPOSITORY = /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?::\d+)?(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)+$/;
const IMAGE_REF = /^(?:sha256:[0-9a-f]{64}|[a-z0-9]+(?:[._-][a-z0-9]+)*(?::\d+)?(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)+@sha256:[0-9a-f]{64})$/;
const PINNED_REF = /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?::\d+)?(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)+@sha256:[0-9a-f]{64}$/;
const LABEL_KEY = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
const LABEL_VALUE = /^[A-Za-z0-9_.:-]{1,200}$/;
const ARG = /^[A-Za-z0-9_./=:-]{1,200}$/;
const OUTPUT_CAP = 64 * 1024;

type Exec = (file: string, args: string[], options: { timeoutMs: number; cwd?: string }) => Promise<SandboxResult>;

/** `execFile` with a deadline and capped output; never throws for a non-zero exit. */
export const execCapped: Exec = (file, args, options) =>
  new Promise((resolve) => {
    const child = execFile(file, args, { timeout: options.timeoutMs, maxBuffer: 8 * 1024 * 1024, killSignal: "SIGKILL", ...(options.cwd ? { cwd: options.cwd } : {}) }, (error, stdout, stderr) => {
      const timedOut = Boolean(error && (error as { killed?: boolean }).killed);
      const code = error ? (typeof (error as { code?: unknown }).code === "number" ? ((error as { code: number }).code) : null) : 0;
      resolve({ exitCode: timedOut ? null : code, timedOut, stdout: String(stdout).slice(-OUTPUT_CAP), stderr: String(stderr).slice(-OUTPUT_CAP) });
    });
    child.stdin?.end();
  });

/** The one line the CLI prints (exit 2, no report, nothing on chain) when Docker cannot build here. */
export const DOCKER_MISSING = "Docker 23+ with buildx not found";
/**
 * The platform of every worker image: the skill machines are Intel TDX virtual machines (linux/amd64). Without it,
 * a verifier run on an Apple Silicon workstation builds and measures a linux/arm64 image that the machine cannot run
 * (found by the literal runbook run, docs/rehearsal.md § 7); on an amd64 host it changes nothing.
 */
export const MACHINE_PLATFORM = "linux/amd64";
/** The oldest Docker Engine the build accepts: BuildKit by default, `--build-context` through buildx. */
export const MIN_DOCKER_MAJOR = 23;

/**
 * Checks, before any build, that Docker can build a skill here: a daemon that answers, Engine 23+,
 * and the buildx plugin (`--build-context`). Returns null when ready, else the reason in a few
 * words (printed after `DOCKER_MISSING`). Without it, a missing tool would read as "the build
 * failed", that is, as a rejected skill.
 */
export async function dockerMissing(options: { binary?: string; exec?: Exec } = {}): Promise<string | null> {
  const docker = options.binary ?? "docker";
  const exec = options.exec ?? execCapped;
  const server = await exec(docker, ["version", "--format", "{{.Server.Version}}"], { timeoutMs: 20_000 });
  if (server.exitCode !== 0) return server.exitCode === null && !server.timedOut ? "no docker command" : "no Docker daemon answered";
  const version = server.stdout.trim();
  const major = /^v?(\d+)\./.exec(version);
  if (major === null) return "the Docker version could not be read";
  if (Number(major[1]) < MIN_DOCKER_MAJOR) return `Docker ${version.slice(0, 32)} is older than ${MIN_DOCKER_MAJOR}`;
  const buildx = await exec(docker, ["buildx", "version"], { timeoutMs: 20_000 });
  if (buildx.exitCode !== 0) return "the buildx plugin is missing";
  return null;
}

/** The Docker CLI. `docker` must be on PATH (or given), with a daemon the verifier owns. */
export function dockerCli(options: { binary?: string; exec?: Exec; buildTimeoutMs?: number; watchMs?: number; /** `--pull` (default true; tests with a local base set false). */ pull?: boolean } = {}): ImageBuilder & SandboxRunner {
  const docker = options.binary ?? "docker";
  const exec = options.exec ?? execCapped;
  return {
    async build(request) {
      if (!TAG.test(request.tag)) throw new DockerError("refused: bad image tag");
      if (request.pushRepository !== null && !REPOSITORY.test(request.pushRepository)) throw new DockerError("refused: bad registry repository");
      if (request.network !== "none" && request.network !== "default") throw new DockerError("refused: bad build network");
      if (request.dockerfile.startsWith(`${request.contextDir}/`)) throw new DockerError("refused: the Dockerfile must be outside the build context");
      const contexts = Object.entries(request.contexts ?? {});
      for (const [name, dir] of contexts) {
        if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name) || !/^\/[A-Za-z0-9_./-]+$/.test(dir) || dir.startsWith(`${request.contextDir}/`)) throw new DockerError("refused: bad build context");
      }
      const labels = Object.entries(request.labels ?? {});
      for (const [key, value] of labels) {
        if (!LABEL_KEY.test(key) || key.length > 128 || !LABEL_VALUE.test(value)) throw new DockerError("refused: bad image label");
      }
      const work = await mkdtemp(join(tmpdir(), "verifier-build-"));
      try {
        const iidFile = join(work, "iid");
        const args = [
          "build",
          "--platform",
          MACHINE_PLATFORM,
          ...(options.pull === false ? [] : ["--pull"]),
          "--no-cache",
          "--network",
          request.network,
          "--iidfile",
          iidFile,
          "--label",
          "org.opencontainers.image.source=skill-package",
          ...labels.flatMap(([key, value]) => ["--label", `${key}=${value}`]),
          ...contexts.flatMap(([name, dir]) => ["--build-context", `${name}=${dir}`]),
          "-t",
          request.tag,
          "-f",
          request.dockerfile,
          request.contextDir,
        ];
        const built = await exec(docker, args, { timeoutMs: options.buildTimeoutMs ?? 15 * 60_000 });
        if (built.exitCode !== 0) throw new DockerError(built.timedOut ? "the build timed out" : "the build failed");
        const imageId = (await readFile(iidFile, "utf8")).trim();
        if (!/^sha256:[0-9a-f]{64}$/.test(imageId)) throw new DockerError("the build gave no image id");
        if (request.pushRepository === null) return { imageRef: imageId, digest: imageId.slice(7), pushed: false };

        const target = `${request.pushRepository}:${request.tag.split(":").at(-1)}`;
        if ((await exec(docker, ["tag", imageId, target], { timeoutMs: 60_000 })).exitCode !== 0) throw new DockerError("could not tag the image");
        if ((await exec(docker, ["push", target], { timeoutMs: 10 * 60_000 })).exitCode !== 0) throw new DockerError("could not push the image");
        const inspected = await exec(docker, ["image", "inspect", "--format", "{{json .RepoDigests}}", imageId], { timeoutMs: 60_000 });
        const digests = JSON.parse(inspected.stdout || "[]") as string[];
        const pinned = digests.find((d) => d.startsWith(`${request.pushRepository}@sha256:`));
        if (pinned === undefined || !IMAGE_REF.test(pinned)) throw new DockerError("the pushed image has no digest");
        return { imageRef: pinned, digest: pinned.slice(pinned.indexOf("@sha256:") + 8), pushed: true };
      } finally {
        await rm(work, { recursive: true, force: true });
      }
    },

    async readPinned(imageRef) {
      if (!PINNED_REF.test(imageRef)) throw new DockerError("refused: the image must be pinned in a registry (repo@sha256:<digest>)");
      const inspect = () => exec(docker, ["image", "inspect", "--format", "{{json .Config.Labels}}", imageRef], { timeoutMs: 60_000 });
      let inspected = await inspect();
      if (inspected.exitCode !== 0) {
        // the machine's platform: on an Apple Silicon host a plain pull looks for linux/arm64 and finds nothing
        if ((await exec(docker, ["pull", "--platform", MACHINE_PLATFORM, imageRef], { timeoutMs: 10 * 60_000 })).exitCode !== 0) throw new DockerError("could not pull the pinned image");
        inspected = await inspect();
        if (inspected.exitCode !== 0) throw new DockerError("could not inspect the pinned image");
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(inspected.stdout.trim() || "null");
      } catch {
        throw new DockerError("could not read the image's labels");
      }
      const labels: Record<string, string> = {};
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [key, value] of Object.entries(parsed)) if (typeof value === "string") labels[key] = value;
      }
      return { labels };
    },

    async run(request) {
      if (!IMAGE_REF.test(request.imageRef)) throw new DockerError("refused: the image must be pinned by digest");
      if (request.command.length === 0 || !request.command.every((a) => ARG.test(a)) || (request.command[0] as string).startsWith("-")) throw new DockerError("refused: unexpected worker command");
      // `--mount` takes comma-separated fields: a folder name with a comma could add a field.
      if ([request.inDir, request.outDir].some((d) => !/^\/[A-Za-z0-9_./-]+$/.test(d))) throw new DockerError("refused: unexpected mount folder");
      const name = `verifier-run-${Math.random().toString(16).slice(2, 14)}`;
      const args = [
        "run",
        "--rm",
        "--platform",
        MACHINE_PLATFORM,
        "--name",
        name,
        "--network",
        "none",
        "--read-only",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--pids-limit",
        "256",
        "--memory",
        "2g",
        "--memory-swap",
        "2g",
        "--cpus",
        "2",
        "--user",
        WORKER_USER,
        "--ulimit",
        `fsize=${OUT_LIMITS.fileBytes}`,
        "--tmpfs",
        "/tmp:rw,nosuid,nodev,size=64m",
        "--mount",
        `type=bind,source=${request.inDir},target=/in,readonly`,
        "--mount",
        `type=bind,source=${request.outDir},target=/out`,
        "--entrypoint",
        request.command[0] as string,
        request.imageRef,
        ...request.command.slice(1),
      ];
      // /out is a folder of ours on the host: watch it, and kill the worker past the cap.
      let outputExceeded = false;
      let checking = false;
      const watch = setInterval(() => {
        if (checking || outputExceeded) return;
        checking = true;
        void folderUsage(request.outDir)
          .then(async (usage) => {
            if (usage.bytes <= OUT_LIMITS.totalBytes && usage.files <= OUT_LIMITS.files) return;
            outputExceeded = true;
            await exec(docker, ["kill", name], { timeoutMs: 30_000 });
          })
          .finally(() => {
            checking = false;
          });
      }, options.watchMs ?? 200);
      let result: SandboxResult;
      try {
        result = await exec(docker, args, { timeoutMs: request.timeoutMs });
      } finally {
        clearInterval(watch);
      }
      if (result.timedOut) await exec(docker, ["rm", "--force", name], { timeoutMs: 30_000 });
      if (!outputExceeded) {
        const usage = await folderUsage(request.outDir);
        outputExceeded = usage.bytes > OUT_LIMITS.totalBytes || usage.files > OUT_LIMITS.files;
      }
      return outputExceeded ? { ...result, outputExceeded } : result;
    },
  };
}
