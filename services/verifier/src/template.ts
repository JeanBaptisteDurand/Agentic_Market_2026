/**
 * The Dockerfile of a skill package: the package's own (written from our template), or ours
 * when the package has none (`template/Dockerfile`, a Node worker that runs `src/cli.ts`).
 *
 * The verifier never builds the creator's Dockerfile text as it is. It parses it, checks it, and
 * builds **the Dockerfile it regenerated from its own parse** (one instruction per line, no
 * comment, no parser directive). So Docker reads exactly what was checked, and a trick of the
 * Dockerfile syntax (a `# syntax=` frontend, an `# escape=` change, a heredoc, a comment inside a
 * continuation) cannot make Docker see something else.
 *
 * The rules keep the build "from source" (spec S5 § 8.1, "jamais une image fournie toute faite"):
 * - every base image is one of ours: a digest of `ALLOWED_BASE_IMAGES` (or an earlier stage);
 * - no parser directive, no `ADD` (remote fetch, archive unpacking), no `SHELL`, no `ONBUILD`,
 *   no heredoc, no `RUN` option (`--mount`, `--security`, `--network`), no `COPY --from` an image;
 * - **every `RUN` runs with no network** (`RUN --network=none` in the regenerated file), except
 *   one form only: the first instruction of a stage built on an allowed base, made of
 *   `apt-get update`, `apt-get install` of packages of `ALLOWED_APT_PACKAGES` (from the base's
 *   own Debian sources), `rm -rf /var/lib/apt/lists/*` and simple user and folder set-up;
 * - a non-root user at the end.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { CheckResult } from "./types.ts";

const TEMPLATE_DIR = join(import.meta.dirname, "..", "template");

export async function readTemplate(): Promise<{ dockerfile: string; dockerignore: string }> {
  return {
    dockerfile: await readFile(join(TEMPLATE_DIR, "Dockerfile"), "utf8"),
    dockerignore: await readFile(join(TEMPLATE_DIR, "dockerignore"), "utf8"),
  };
}

/**
 * The base images a skill may start from, by digest, with the repository names it may be written
 * with. Add one only after pinning it here in a reviewed commit.
 */
export const ALLOWED_BASE_IMAGES: Readonly<Record<string, readonly string[]>> = {
  // node:24.23.0-trixie-slim, multi-platform index (linux/amd64 and linux/arm64), pinned 2026-12-03
  "sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143": ["node", "library/node", "docker.io/library/node"],
};

/** Debian packages a skill may install (with network, from its base image's own sources). */
export const ALLOWED_APT_PACKAGES: ReadonlySet<string> = new Set(["ffmpeg"]);

const ALLOWED_INSTRUCTIONS = new Set(["FROM", "RUN", "COPY", "WORKDIR", "ENV", "USER", "ENTRYPOINT", "CMD", "LABEL", "ARG", "EXPOSE", "STOPSIGNAL"]);

export type DockerInstruction = { line: number; instruction: string; args: string };

/**
 * One instruction per entry: continuation lines joined, comment lines dropped (also inside a
 * continuation, as Docker does), blank lines inside a continuation skipped. A line that is not an
 * instruction comes back with `instruction: ""` (the check refuses it).
 */
export function dockerInstructions(text: string): DockerInstruction[] {
  const out: DockerInstruction[] = [];
  const lines = text.split(/\r?\n/);
  let buffer = "";
  let start = 0;
  const flush = () => {
    const trimmed = buffer.trim();
    buffer = "";
    if (trimmed === "") return;
    const m = /^([A-Za-z]+)(?:\s+(.*))?$/.exec(trimmed);
    out.push(m ? { line: start, instruction: (m[1] as string).toUpperCase(), args: (m[2] ?? "").trim() } : { line: start, instruction: "", args: trimmed });
  };
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] as string;
    if (/^\s*#/.test(raw)) continue;
    if (raw.trim() === "") continue;
    if (buffer === "") start = i + 1;
    const continued = /\\\s*$/.test(raw);
    buffer += `${continued ? raw.replace(/\\\s*$/, "") : raw} `;
    if (!continued) flush();
  }
  flush();
  return out;
}

/** The leading `--name=value` options of an instruction, and the rest. */
function splitOptions(args: string): { options: string[]; rest: string } {
  const options: string[] = [];
  let rest = args;
  for (;;) {
    const m = /^(--[A-Za-z-]+(?:=\S*)?)\s*/.exec(rest);
    if (m === null) break;
    options.push(m[1] as string);
    rest = rest.slice(m[0].length);
  }
  return { options, rest };
}

/** True when the image reference is an allowed base (`[repo][:tag]@sha256:<digest>`). */
export function isAllowedBase(image: string): boolean {
  const m = /^([a-z0-9][a-z0-9._/-]*)(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?@(sha256:[0-9a-f]{64})$/.exec(image);
  if (m === null) return false;
  const repos = ALLOWED_BASE_IMAGES[m[2] as string];
  return repos !== undefined && repos.includes(m[1] as string);
}

const APT_OPTION = /^(?:--yes|-y|-qq|-q|--quiet|--no-install-recommends)$/;
const APT_PACKAGE = /^([a-z0-9][a-z0-9.+-]*)(?:=[A-Za-z0-9.+:~-]+)?$/;
const SETUP_SEGMENT = /^(?:groupadd|useradd|mkdir|chown|chmod)(?: [A-Za-z0-9_./:=,+-]+)*$/;

/**
 * The packages of an "apt step" (the only `RUN` that may have network), or null when the
 * command is not exactly that form. Shell form only; segments joined by `&&`.
 */
export function aptStepPackages(command: string): string[] | null {
  if (command.startsWith("[")) return null;
  const segments = command.split("&&").map((s) => s.trim().replace(/\s+/g, " "));
  const packages: string[] = [];
  let installs = 0;
  for (const segment of segments) {
    if (segment === "apt-get update" || segment === "rm -rf /var/lib/apt/lists/*" || SETUP_SEGMENT.test(segment)) continue;
    const words = segment.split(" ");
    if (words[0] !== "apt-get" || words[1] !== "install") return null;
    installs += 1;
    let i = 2;
    while (i < words.length && APT_OPTION.test(words[i] as string)) i += 1;
    if (i === words.length) return null;
    for (const word of words.slice(i)) {
      const m = APT_PACKAGE.exec(word);
      if (m === null) return null;
      packages.push(m[1] as string);
    }
  }
  return installs > 0 ? packages : null;
}

export type PreparedDockerfile = CheckResult & {
  /** The Dockerfile the verifier builds (regenerated from its parse); empty when refused. */
  text: string;
  /** "default" only when an allowed apt step needs it; every other `RUN` has no network. */
  network: "none" | "default";
  aptPackages: string[];
};

const DIRECTIVE = /^\s*#\s*[A-Za-z][A-Za-z0-9_-]*\s*=/;

/** Checks a Dockerfile and regenerates the one that is built. */
export function prepareDockerfile(source: string): PreparedDockerfile {
  const problems: string[] = [];
  source.split(/\r?\n/).forEach((raw, i) => {
    if (DIRECTIVE.test(raw)) problems.push(`line ${i + 1}: parser directives (# syntax=, # escape=, # check=) are not allowed`);
  });

  const instructions = dockerInstructions(source);
  const stages: string[] = [];
  const out: string[] = [];
  const aptPackages: string[] = [];
  let froms = 0;
  let lastUser: string | null = null;
  // Instructions since the current FROM, and whether that FROM is an allowed base.
  let sinceFrom = 0;
  let fromAllowedBase = false;

  for (const { line, instruction, args } of instructions) {
    const at = `line ${line}`;
    if (instruction === "") {
      problems.push(`${at}: not a Dockerfile instruction`);
      continue;
    }
    if (instruction === "ADD") {
      problems.push(`${at}: ADD is not allowed (it fetches URLs and unpacks archives): use COPY`);
      continue;
    }
    if (instruction === "ONBUILD") {
      problems.push(`${at}: ONBUILD is not allowed`);
      continue;
    }
    if (!ALLOWED_INSTRUCTIONS.has(instruction)) {
      problems.push(`${at}: ${instruction} is not allowed`);
      continue;
    }
    if (/\\$/.test(args)) {
      problems.push(`${at}: an instruction may not end with a backslash`);
      continue;
    }
    if ((instruction === "RUN" || instruction === "COPY") && args.includes("<<")) {
      problems.push(`${at}: heredocs are not allowed`);
      continue;
    }
    if (froms === 0 && instruction !== "FROM" && instruction !== "ARG") {
      problems.push(`${at}: ${instruction} before the first FROM`);
      continue;
    }

    if (instruction === "FROM") {
      froms += 1;
      const { options, rest } = splitOptions(args);
      for (const option of options) {
        if (!/^--platform=linux\/(?:amd64|arm64)$/.test(option)) problems.push(`${at}: FROM ${option.split("=")[0]} is not allowed (only --platform=linux/amd64 or linux/arm64)`);
      }
      const parts = rest.split(/\s+/).filter(Boolean);
      const image = parts[0] ?? "";
      if (parts.length !== 1 && !(parts.length === 3 && parts[1]?.toLowerCase() === "as" && /^[a-z][a-z0-9_.-]{0,63}$/i.test(parts[2] as string))) {
        problems.push(`${at}: FROM must be "<image> [AS <name>]"`);
      }
      const fromStage = stages.includes(image.toLowerCase());
      fromAllowedBase = !fromStage && isAllowedBase(image);
      if (!fromStage && !fromAllowedBase) {
        problems.push(/@sha256:[0-9a-f]{64}$/.test(image) ? `${at}: base image not in the verifier's allow-list (${image.slice(0, 80)})` : `${at}: base image not pinned by sha256 digest`);
      }
      if (parts.length === 3) stages.push((parts[2] as string).toLowerCase());
      else stages.push(`#${froms - 1}`);
      lastUser = null;
      sinceFrom = 0;
      out.push(`FROM ${args}`);
      continue;
    }

    sinceFrom += 1;
    if (instruction === "RUN") {
      const { options, rest } = splitOptions(args);
      let refused = false;
      for (const option of options) {
        if (option === "--network=none") continue;
        refused = true;
        if (/^--mount=.*type=(?:secret|ssh)/.test(option)) problems.push(`${at}: build secrets or SSH agent are not allowed`);
        else if (option.startsWith("--network=host")) problems.push(`${at}: the build may not use the host network`);
        else if (option.startsWith("--security")) problems.push(`${at}: insecure build steps are not allowed`);
        else problems.push(`${at}: RUN option not allowed: ${option.split("=")[0]}`);
      }
      if (refused) continue;
      const packages = options.length === 0 && sinceFrom === 1 && fromAllowedBase ? aptStepPackages(rest) : null;
      if (packages !== null) {
        const outside = packages.filter((p) => !ALLOWED_APT_PACKAGES.has(p));
        if (outside.length > 0) {
          problems.push(`${at}: apt package not in the verifier's allow-list: ${outside.slice(0, 5).join(", ")}`);
          continue;
        }
        aptPackages.push(...packages);
        out.push(`RUN ${rest}`);
      } else {
        if (/\bapt(?:-get)?\s+install\b/.test(rest)) {
          problems.push(`${at}: apt-get install must be the first instruction after an allowed FROM, alone with apt-get update, rm -rf /var/lib/apt/lists/* and user or folder set-up`);
          continue;
        }
        out.push(`RUN --network=none ${rest}`);
      }
      continue;
    }

    if (instruction === "COPY") {
      const { options } = splitOptions(args);
      for (const option of options) {
        const name = option.split("=")[0] as string;
        if (name === "--chown" || name === "--chmod" || name === "--link") continue;
        if (name === "--from") {
          const from = option.slice("--from=".length).toLowerCase();
          const index = /^\d+$/.test(from) ? Number(from) : -1;
          if (!stages.includes(from) && !(index >= 0 && index < stages.length - 1)) problems.push(`${at}: COPY --from an image outside this Dockerfile`);
          continue;
        }
        problems.push(`${at}: COPY option not allowed: ${name}`);
      }
    }
    if (instruction === "USER") lastUser = args.split(/\s+/)[0] ?? "";
    out.push(`${instruction} ${args}`);
  }

  if (froms === 0) problems.push("no FROM instruction");
  if (lastUser === null || /^(root|0)(:.*)?$/.test(lastUser)) problems.push("the worker must run as a non-root USER");
  const ok = problems.length === 0;
  return { ok, problems, text: ok ? `${out.join("\n")}\n` : "", network: ok && aptPackages.length > 0 ? "default" : "none", aptPackages: ok ? aptPackages : [] };
}

/** The rules of our template for a Dockerfile. An empty problem list means the Dockerfile is accepted. */
export function checkDockerfile(text: string): CheckResult {
  const { ok, problems } = prepareDockerfile(text);
  return { ok, problems };
}
