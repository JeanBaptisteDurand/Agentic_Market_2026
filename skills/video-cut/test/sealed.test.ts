/**
 * The worker is sealed by construction (rule I3 is enforced by the compose; these checks keep the
 * code honest): no network code, only ffmpeg and ffprobe started without a shell, no dependency,
 * and an image that runs as a non-root user with only the worker's files.
 */
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const here = (relative: string) => new URL(relative, import.meta.url);
const workerFiles = readdirSync(here("../src/worker/")).filter((name) => name.endsWith(".ts"));
const shipped = [
  ...workerFiles.map((name) => ({ name: `worker/${name}`, text: readFileSync(here(`../src/worker/${name}`), "utf8") })),
  { name: "limits.ts", text: readFileSync(here("../src/limits.ts"), "utf8") },
  { name: "types.ts", text: readFileSync(here("../src/types.ts"), "utf8") },
];

const ALLOWED_BUILTINS = ["node:child_process", "node:crypto", "node:fs", "node:fs/promises", "node:path"];

function importsOf(text: string): string[] {
  return [...text.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+"([^"]+)"/gm)].map((match) => match[1] ?? "");
}

describe("the worker's code", () => {
  it("imports only a few Node built-ins and its own files (nothing to install in the image)", () => {
    for (const file of shipped) {
      for (const specifier of importsOf(file.text)) {
        const ok =
          ALLOWED_BUILTINS.includes(specifier) ||
          (file.name.startsWith("worker/") && /^\.\/[a-z]+\.ts$/.test(specifier)) ||
          (file.name.startsWith("worker/") && /^\.\.\/(limits|types)\.ts$/.test(specifier)) ||
          (!file.name.startsWith("worker/") && /^\.\/(limits|types)\.ts$/.test(specifier));
        expect(ok, `${file.name} imports ${specifier}`).toBe(true);
      }
    }
  });

  it("has no network code", () => {
    const network =
      /node:(net|http|https|http2|dgram|dns|tls)\b|\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|\bundici\b/;
    for (const file of shipped) expect(file.text, file.name).not.toMatch(network);
  });

  it("starts processes in one place, without a shell, and evaluates no code", () => {
    for (const file of shipped) {
      if (file.name !== "worker/exec.ts") expect(file.text, file.name).not.toMatch(/node:child_process|\bspawn\s*\(/);
      expect(file.text, file.name).not.toMatch(/\beval\s*\(|new Function\s*\(|\bexecSync\b|(?<!\.)\bexec\s*\(/);
    }
    const exec = shipped.find((file) => file.name === "worker/exec.ts")?.text ?? "";
    expect(exec).toContain("shell: false");
    expect(exec).toMatch(/env: \{ PATH: /);
  });
});

describe("the worker image", () => {
  const dockerfile = readFileSync(here("../Dockerfile"), "utf8");
  const ignore = readFileSync(here("../.dockerignore"), "utf8");
  const lines = dockerfile.split("\n").filter((line) => line.trim() && !line.trim().startsWith("#"));

  it("is Node 24 slim pinned by digest, with ffmpeg", () => {
    expect(lines[0]).toMatch(/^FROM node:24\.\d+\.\d+-[a-z]+-slim@sha256:[0-9a-f]{64}$/);
    expect(dockerfile).toMatch(/apt-get install --yes --no-install-recommends ffmpeg\b/);
    expect(dockerfile).not.toMatch(/\b(curl|wget|openssh|netcat|ncat)\b/);
  });

  it("runs the worker on /in and /out as a non-root user, and opens no port", () => {
    const user = lines.filter((line) => line.startsWith("USER "));
    expect(user).toHaveLength(1);
    expect(user[0]).not.toMatch(/\b(root|0)(:|$)/);
    expect(lines.at(-2)).toBe('ENTRYPOINT ["node", "/app/src/worker/main.ts"]');
    expect(lines.at(-1)).toBe('CMD ["render", "--in", "/in", "--out", "/out"]');
    expect(dockerfile).not.toMatch(/^\s*EXPOSE\b/m);
  });

  it("copies only the worker's files", () => {
    const copies = lines.filter((line) => line.startsWith("COPY "));
    expect(copies).toEqual([
      "COPY package.json ./",
      "COPY src/limits.ts src/types.ts ./src/",
      "COPY src/worker/ ./src/worker/",
    ]);
    expect(ignore.split("\n").filter((line) => line && !line.startsWith("#"))[0]).toBe("*");
    expect(ignore).not.toMatch(/^!.*(manifest|plan|node_modules|test)/m);
  });
});
