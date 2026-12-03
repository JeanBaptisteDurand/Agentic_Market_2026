/**
 * The Dockerfile of a skill package: the package's own (written from our template), or ours
 * when the package has none (`template/Dockerfile`, a Node worker that runs `src/cli.ts`).
 *
 * The checks keep the build "from source": every base image pinned by its sha256 digest, no
 * remote `ADD`, no build secrets or SSH agent, no host network for the build, and a non-root
 * user at the end. The image itself is always built here, never pulled from the creator.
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

/** Joins continuation lines and drops comments: one instruction per entry. */
export function dockerInstructions(text: string): Array<{ line: number; instruction: string; args: string }> {
  const out: Array<{ line: number; instruction: string; args: string }> = [];
  const lines = text.split(/\r?\n/);
  let buffer = "";
  let start = 0;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] as string;
    if (buffer === "" && /^\s*#/.test(raw)) continue;
    if (buffer === "") start = i + 1;
    const continued = /\\\s*$/.test(raw);
    buffer += `${continued ? raw.replace(/\\\s*$/, "") : raw} `;
    if (continued) continue;
    const trimmed = buffer.trim();
    buffer = "";
    if (trimmed === "") continue;
    const m = /^([A-Za-z]+)\s*(.*)$/.exec(trimmed);
    if (m) out.push({ line: start, instruction: (m[1] as string).toUpperCase(), args: (m[2] as string).trim() });
  }
  return out;
}

const PINNED = /@sha256:[0-9a-f]{64}(\s|$)/;

/** The rules of our template for a Dockerfile. An empty problem list means the Dockerfile is accepted. */
export function checkDockerfile(text: string): CheckResult {
  const problems: string[] = [];
  const instructions = dockerInstructions(text);
  const stages = new Set<string>();
  let froms = 0;
  let lastUser: string | null = null;
  for (const { line, instruction, args } of instructions) {
    if (instruction === "FROM") {
      froms += 1;
      const parts = args.split(/\s+/).filter((p) => !p.startsWith("--"));
      const image = parts[0] ?? "";
      const alias = parts[1]?.toLowerCase() === "as" ? parts[2] : undefined;
      if (/--platform/.test(args) && !/--platform=linux\/(amd64|arm64)\b/.test(args)) problems.push(`line ${line}: FROM --platform must be linux/amd64 or linux/arm64`);
      if (!stages.has(image) && !PINNED.test(`${image} `)) problems.push(`line ${line}: base image not pinned by sha256 digest`);
      if (alias) stages.add(alias);
      lastUser = null;
    }
    if (instruction === "ADD" && /\b(https?|git|ftp):\/\/|git@/i.test(args)) problems.push(`line ${line}: ADD of a remote source (only files of the package may enter the image)`);
    if (instruction === "RUN" && /--mount=[^\s]*type=(secret|ssh)/.test(args)) problems.push(`line ${line}: build secrets or SSH agent are not allowed`);
    if (instruction === "RUN" && /--network=host/.test(args)) problems.push(`line ${line}: the build may not use the host network`);
    if (instruction === "RUN" && /--security=insecure/.test(args)) problems.push(`line ${line}: insecure build steps are not allowed`);
    if ((instruction === "COPY" || instruction === "ADD") && /--from=([A-Za-z0-9_.\/:@-]+)/.test(args)) {
      const from = /--from=([A-Za-z0-9_.\/:@-]+)/.exec(args)?.[1] ?? "";
      if (!stages.has(from) && !/^\d+$/.test(from)) problems.push(`line ${line}: COPY --from an image outside this Dockerfile`);
    }
    if (instruction === "USER") lastUser = args.split(/\s+/)[0] ?? "";
    if (instruction === "ONBUILD") problems.push(`line ${line}: ONBUILD is not allowed`);
  }
  if (froms === 0) problems.push("no FROM instruction");
  if (lastUser === null || /^(root|0)(:.*)?$/.test(lastUser)) problems.push("the worker must run as a non-root USER");
  return { ok: problems.length === 0, problems };
}
