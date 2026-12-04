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
 *
 * And the worker's **final stage** (the image the skill machine runs, under our supervisor, I13)
 * must leave our supervisor and the `node` that runs it untouched (the creator's code runs as
 * 10001, the supervisor as root; skill-machine.md § 2):
 * - it starts directly `FROM` an allowed base (not from another stage of the file);
 * - its only `RUN` is the system step (apt of allowed packages, user and folder set-up), before
 *   every `COPY`: `useradd` with listed options and `--no-create-home` (no home made from a
 *   skeleton), `groupadd`, `mkdir`, `chmod` (no setuid bit), `chown` on `/app`, `/in`, `/out`, `/tmp`
 *   only; anything else is built in an earlier stage and copied in with `COPY --from`;
 * - `COPY` and `WORKDIR` stay under `/app` (no `$` in them): nothing lands on the system's paths;
 *   one `COPY --from` at most, after every other `COPY` (a stage's output may hold a link that a
 *   later `COPY` would write through);
 * - `ENV` only `NODE_ENV`, `LANG`, `LC_ALL`, `TZ` (no `NODE_OPTIONS`, `LD_PRELOAD`, `PATH`…), and
 *   no `ARG` (a build argument is in the environment of its `RUN`, which runs as root);
 * - stage names starting with `<brand>-` are ours.
 * Then the verifier appends **its own last stage** (`workerWrapperStage`): `USER 0:0`, `/ctl` and
 * `/skill-base` made afresh, our supervisor (from a build context of ours) as the entry point, checked
 * to be a plain file, the commands per mode. That final
 * image is the one measured, pushed and pinned.
 */
import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { BRAND } from "@am/sdk";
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
 * True when a `RUN` command is the "system step" only: `apt-get update`, `apt-get install` (its
 * packages are checked apart), `rm -rf /var/lib/apt/lists/*` and simple user and folder set-up.
 */
export function isSystemStep(command: string): boolean {
  if (command.startsWith("[")) return false;
  return command
    .split("&&")
    .map((s) => s.trim().replace(/\s+/g, " "))
    .every((segment) => segment === "apt-get update" || segment === "rm -rf /var/lib/apt/lists/*" || SETUP_SEGMENT.test(segment) || /^apt-get install(?: [A-Za-z0-9.+:=~-]+)+$/.test(segment));
}

/** The folders outside `/app` the worker's final stage may create or set up (exact paths). */
export const FINAL_SETUP_PATHS: ReadonlySet<string> = new Set(["/in", "/out", "/tmp"]);

/** Options of the set-up commands in the final stage, with their number of values. */
const SETUP_OPTIONS: Readonly<Record<string, Readonly<Record<string, 0 | 1>>>> = {
  // no -m/-k/-b/-R/-P/-K/-D…: a home created from a skeleton (or a login.defs override) would copy
  // the creator's files anywhere on the system, as root
  useradd: { "--system": 0, "-r": 0, "--uid": 1, "-u": 1, "--gid": 1, "-g": 1, "--groups": 1, "-G": 1, "--no-create-home": 0, "-M": 0, "--home-dir": 1, "-d": 1, "--shell": 1, "-s": 1, "--no-user-group": 0, "-N": 0, "--user-group": 0, "-U": 0, "--no-log-init": 0, "-l": 0, "--comment": 1, "-c": 1 },
  groupadd: { "--system": 0, "-r": 0, "--gid": 1, "-g": 1, "--force": 0, "-f": 0 },
  mkdir: { "-p": 0, "--parents": 0, "-m": 1, "--mode": 1 },
  chmod: { "-R": 0, "--recursive": 0 },
  chown: { "-R": 0, "--recursive": 0 },
};
const OCTAL_MODE = /^0?[0-7]{3}$/;
const SYMBOLIC_MODE = /^[ugoa]*[-+=][rwxX]*(?:,[ugoa]*[-+=][rwxX]*)*$/;
const ACCOUNT = /^[a-z_][a-z0-9_-]{0,31}$/;
const OWNER = /^[A-Za-z0-9_-]{1,32}(?::[A-Za-z0-9_-]{0,32})?$/;

/** True when a path of the final stage's set-up is `/app` (or under it) or one of `FINAL_SETUP_PATHS`. */
function finalSetupPathAllowed(path: string): boolean {
  if (!path.startsWith("/") || path.split("/").some((part) => part === "." || part === "..")) return false;
  const p = path.length > 1 ? path.replace(/\/+$/, "") : path;
  if (p.includes("//")) return false;
  return underApp(p) || FINAL_SETUP_PATHS.has(p);
}

/**
 * Why one `&&` segment of the final stage's system step is refused (null when it is fine). The
 * segment runs as root in the image the skill machine runs: user and folder set-up only, with
 * listed options, on `/app`, `/in`, `/out`, `/tmp` only; never anything that could reach the
 * supervisor's folder or `node`.
 */
export function finalSetupSegmentProblem(segment: string): string | null {
  if (segment === "apt-get update" || segment === "rm -rf /var/lib/apt/lists/*" || /^apt-get install(?: [A-Za-z0-9.+:=~-]+)+$/.test(segment)) return null;
  if (!SETUP_SEGMENT.test(segment)) return `not a set-up command: ${segment.slice(0, 60)}`;
  const [command, ...tokens] = segment.split(" ") as [string, ...string[]];
  const table = SETUP_OPTIONS[command] as Readonly<Record<string, 0 | 1>>;
  const options = new Map<string, string | null>();
  const operands: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] as string;
    if (!token.startsWith("-") || (command === "chmod" && operands.length === 0 && SYMBOLIC_MODE.test(token))) {
      operands.push(token);
      continue;
    }
    const eq = token.startsWith("--") ? token.indexOf("=") : -1;
    const name = eq > 0 ? token.slice(0, eq) : token;
    const arity = table[name];
    if (arity === undefined) return `${command} option not allowed in the worker's final stage: ${name.slice(0, 30)}`;
    if (arity === 0) {
      if (eq > 0) return `${command} ${name} takes no value`;
      options.set(name, null);
      continue;
    }
    const value = eq > 0 ? token.slice(eq + 1) : tokens[++i];
    if (value === undefined || value === "") return `${command} ${name} needs a value`;
    options.set(name, value);
  }
  if (command === "useradd" || command === "groupadd") {
    if (operands.length !== 1 || !ACCOUNT.test(operands[0] as string)) return `${command} takes one account name`;
    if (command === "useradd" && !options.has("-M") && !options.has("--no-create-home")) return "useradd needs --no-create-home in the worker's final stage";
    return null;
  }
  let paths = operands;
  if (command === "mkdir") {
    const mode = options.get("-m") ?? options.get("--mode");
    if (mode !== undefined && mode !== null && !OCTAL_MODE.test(mode)) return `mkdir mode not allowed: ${mode.slice(0, 10)}`;
  } else {
    const first = operands[0];
    if (command === "chmod" && (first === undefined || !(OCTAL_MODE.test(first) || SYMBOLIC_MODE.test(first)))) return "chmod needs a plain mode (no setuid, setgid or sticky bit)";
    if (command === "chown" && (first === undefined || !OWNER.test(first))) return "chown needs an owner";
    paths = operands.slice(1);
  }
  if (paths.length === 0) return `${command} needs a path`;
  const outside = paths.find((p) => !finalSetupPathAllowed(p));
  if (outside !== undefined) return `${command} may only touch ${APP_DIR}, ${[...FINAL_SETUP_PATHS].join(", ")} in the worker's final stage (not ${outside.slice(0, 60)})`;
  return null;
}

/** Why the final stage's `RUN` is refused (empty when it is the system step, checked segment by segment). */
export function finalSystemStepProblems(command: string): string[] {
  if (command.startsWith("[")) return ["exec-form RUN"];
  return command
    .split("&&")
    .map((s) => s.trim().replace(/\s+/g, " "))
    .map(finalSetupSegmentProblem)
    .filter((p): p is string => p !== null);
}

/** Environment names the worker's final stage may set (the supervisor's `node` reads none of them). */
export const ALLOWED_FINAL_ENV: ReadonlySet<string> = new Set(["NODE_ENV", "LANG", "LC_ALL", "TZ"]);
/** Stage names reserved for the verifier's own stages. */
export const RESERVED_STAGE_PREFIX = `${BRAND.name}-`;
/** Where the creator's files go in the worker image. */
export const APP_DIR = "/app";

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
  /** The name of the last stage in `text` (the creator's worker), for the verifier's wrapper stage. */
  finalStage: string;
  /** The final stage's exec-form `ENTRYPOINT` and `CMD` (null when absent or in shell form). */
  entrypoint: string[] | null;
  cmd: string[] | null;
};

/** An exec-form instruction argument (`["a", "b"]`), or null. */
function execForm(args: string): string[] | null {
  if (!args.startsWith("[")) return null;
  try {
    const parsed = JSON.parse(args) as unknown;
    return Array.isArray(parsed) && parsed.every((a) => typeof a === "string") ? (parsed as string[]) : null;
  } catch {
    return null;
  }
}

/** The destination of a `COPY` (shell or JSON form), after its options. */
function copyDestination(rest: string): string | null {
  const json = execForm(rest);
  if (json !== null) return json.length >= 2 ? (json.at(-1) as string) : null;
  const words = rest.split(/\s+/).filter(Boolean);
  return words.length >= 2 ? (words.at(-1) as string) : null;
}

/** True when `path` (resolved) is `/app` or under it. */
function underApp(path: string): boolean {
  return path === APP_DIR || path.startsWith(`${APP_DIR}/`);
}

/** The names an `ENV` instruction sets (`ENV A=1 B="x y"` or the legacy `ENV A value`). */
function envNames(args: string): string[] {
  const first = args.split(/\s+/)[0] ?? "";
  if (!first.includes("=")) return [first];
  return [...args.matchAll(/(?:^|\s)([^\s=]+)=/g)].map((m) => m[1] as string);
}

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
  // The final stage's facts (reset at each FROM; what is left at the end is the last stage's).
  let finalName = "";
  let finalFromBase = false;
  let workdir = "/";
  let entrypoint: string[] | null = null;
  let cmd: string[] | null = null;
  let finalProblems: string[] = [];
  let copiedFromStage = false;
  let copied = false;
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
      if (parts.length === 3 && (parts[2] as string).toLowerCase().startsWith(RESERVED_STAGE_PREFIX)) problems.push(`${at}: stage names starting with ${RESERVED_STAGE_PREFIX} are the verifier's`);
      lastUser = null;
      sinceFrom = 0;
      finalName = parts.length === 3 ? (parts[2] as string).toLowerCase() : `${RESERVED_STAGE_PREFIX}package`;
      finalFromBase = fromAllowedBase;
      workdir = "/";
      entrypoint = null;
      cmd = null;
      finalProblems = [];
      copiedFromStage = false;
      copied = false;
      out.push(parts.length === 3 ? `FROM ${args}` : `FROM ${args} AS ${finalName}`);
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
      if (!isSystemStep(rest)) finalProblems.push(`${at}: the worker's final stage may RUN only the system step (apt-get of allowed packages, user and folder set-up): build in an earlier stage and COPY --from it into ${APP_DIR}`);
      else for (const problem of finalSystemStepProblems(rest)) finalProblems.push(`${at}: ${problem}`);
      // the system step runs as root: before any of the creator's files is in the stage
      if (copied) finalProblems.push(`${at}: in the worker's final stage, the system step comes before every COPY`);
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
    if (instruction === "COPY") {
      // A stage's output may hold a link (/app/bin -> /usr/local/bin): nothing is copied after it,
      // so no later COPY can write through such a link onto the system's files.
      copied = true;
      if (copiedFromStage) finalProblems.push(`${at}: in the worker's final stage, one COPY --from at most, after every other COPY`);
      if (splitOptions(args).options.some((o) => o.startsWith("--from="))) copiedFromStage = true;
      const dest = copyDestination(splitOptions(args).rest);
      if (dest === null || dest.includes("$")) finalProblems.push(`${at}: COPY needs a plain destination (no variable) in the worker's final stage`);
      else if (!underApp(posix.resolve(workdir, dest))) finalProblems.push(`${at}: the worker's final stage copies only under ${APP_DIR}`);
    }
    if (instruction === "WORKDIR") {
      if (args.includes("$")) finalProblems.push(`${at}: WORKDIR takes no variable in the worker's final stage`);
      else {
        workdir = posix.resolve(workdir, args.trim());
        if (!underApp(workdir)) finalProblems.push(`${at}: the worker's WORKDIR must be ${APP_DIR} or under it`);
      }
    }
    if (instruction === "ENV") {
      for (const name of envNames(args)) if (!ALLOWED_FINAL_ENV.has(name)) finalProblems.push(`${at}: ENV ${name.slice(0, 40)} is not allowed in the worker's final stage (only ${[...ALLOWED_FINAL_ENV].join(", ")})`);
    }
    // a build argument is in the environment of the stage's RUN (as root): ARG LD_PRELOAD=/app/x.so
    // would run the creator's code as root in the system step
    if (instruction === "ARG") finalProblems.push(`${at}: ARG is not allowed in the worker's final stage`);
    if (instruction === "ENTRYPOINT") entrypoint = execForm(args);
    if (instruction === "CMD") cmd = execForm(args);
    if (instruction === "USER") lastUser = args.split(/\s+/)[0] ?? "";
    out.push(`${instruction} ${args}`);
  }

  if (froms === 0) problems.push("no FROM instruction");
  if (lastUser === null || /^(root|0)(:.*)?$/.test(lastUser)) problems.push("the worker must run as a non-root USER");
  if (froms > 0 && !finalFromBase) problems.push("the worker's final stage must start FROM an allowed base image (not from another stage)");
  problems.push(...finalProblems);
  const ok = problems.length === 0;
  return {
    ok,
    problems,
    text: ok ? `${out.join("\n")}\n` : "",
    network: ok && aptPackages.length > 0 ? "default" : "none",
    aptPackages: ok ? aptPackages : [],
    finalStage: finalName,
    entrypoint,
    cmd,
  };
}

/** The build context name of the verifier's supervisor (`--build-context`). */
export const SUPERVISOR_CONTEXT = `${RESERVED_STAGE_PREFIX}supervisor`;
/** Where the supervisor goes in the worker image, and the `node` that runs it (the base image's). */
export const SUPERVISOR_DIR = "/skill-base";
export const SUPERVISOR_PATH = `${SUPERVISOR_DIR}/supervisor.ts`;
export const SUPERVISOR_NODE = "/usr/local/bin/node";
const MODE = /^[a-z][a-z0-9-]{0,31}$/;
const COMMAND_ARG = /^[A-Za-z0-9_./=:-]{1,200}$/;

/** The commands per mode, checked: names like `analyze`, argument arrays of plain words. */
export function checkWorkerCommands(commands: Record<string, string[]>): string[] {
  const problems: string[] = [];
  const modes = Object.keys(commands);
  if (modes.length === 0 || modes.length > 8) problems.push("the worker needs 1 to 8 modes");
  for (const [mode, argv] of Object.entries(commands)) {
    if (!MODE.test(mode)) problems.push(`bad mode name ${mode.slice(0, 32)}`);
    if (!Array.isArray(argv) || argv.length === 0 || argv.length > 32 || !argv.every((a) => typeof a === "string" && COMMAND_ARG.test(a)) || String(argv[0]).startsWith("-")) problems.push(`mode ${mode.slice(0, 32)}: the command must be 1 to 32 plain words`);
  }
  return problems;
}

/**
 * The verifier's own last stage: the creator's worker under our supervisor (the skill machine's
 * worker image, docs/contracts/skill-machine.md § 2). The supervisor comes from our build context
 * (`SUPERVISOR_CONTEXT`, the file alone), runs as root (the compose keeps KILL, SETUID, SETGID) with
 * the base image's `node`, and runs each mode's command as 10001; `/ctl` is its own folder.
 */
export function workerWrapperStage(finalStage: string, commands: Record<string, string[]>): string {
  const problems = checkWorkerCommands(commands);
  if (problems.length > 0) throw new Error(problems[0]);
  if (!/^[a-z0-9][a-z0-9_.-]{0,63}$/.test(finalStage)) throw new Error("bad stage name");
  return [
    `FROM ${finalStage} AS ${RESERVED_STAGE_PREFIX}worker`,
    "USER 0:0",
    "WORKDIR /",
    // whatever the creator's stage left there, the supervisor's folder and /ctl are made afresh by
    // us, and the entry point is checked to be our file (not a folder holding a package of theirs)
    `RUN --network=none rm -rf ${SUPERVISOR_DIR} /ctl && mkdir -m 0755 ${SUPERVISOR_DIR} /ctl`,
    `COPY --from=${SUPERVISOR_CONTEXT} --chown=0:0 --chmod=0444 supervisor.ts ${SUPERVISOR_PATH}`,
    `RUN --network=none test -d ${SUPERVISOR_DIR} && test ! -L ${SUPERVISOR_DIR} && test -f ${SUPERVISOR_PATH} && test ! -L ${SUPERVISOR_PATH} && test -f ${SUPERVISOR_NODE} && test ! -L ${SUPERVISOR_NODE}`,
    `ENV SKILL_WORKER_COMMANDS='${JSON.stringify(commands)}'`,
    "STOPSIGNAL SIGTERM",
    `ENTRYPOINT ["${SUPERVISOR_NODE}", "${SUPERVISOR_PATH}"]`,
    "CMD []",
    "",
  ].join("\n");
}

/** The rules of our template for a Dockerfile. An empty problem list means the Dockerfile is accepted. */
export function checkDockerfile(text: string): CheckResult {
  const { ok, problems } = prepareDockerfile(text);
  return { ok, problems };
}
