/** Running the person's tools (`opencode`, the coding assistant's CLI) with a timeout; never through a shell. */
import { execFile } from "node:child_process";

export type CommandResult = { found: boolean; code: number | null; stdout: string; stderr: string };

export type RunCommand = (command: string, args: string[], options?: { timeoutMs?: number }) => Promise<CommandResult>;

/** A runner bound to an environment (tests pass a PATH with fake binaries). */
export function commandRunner(env: Record<string, string | undefined> = process.env): RunCommand {
  return (command, args, options = {}) =>
    new Promise((resolve) => {
      execFile(command, args, { env: env as NodeJS.ProcessEnv, timeout: options.timeoutMs ?? 30_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
        if (error && (error as NodeJS.ErrnoException).code === "ENOENT") {
          resolve({ found: false, code: null, stdout: "", stderr: "" });
          return;
        }
        const code = error ? (typeof (error as { code?: unknown }).code === "number" ? ((error as { code: number }).code as number) : 1) : 0;
        resolve({ found: true, code, stdout: String(stdout), stderr: String(stderr) });
      });
    });
}

export type Version = { major: number; minor: number; patch: number; text: string };

/** The first `x.y.z` in a `--version` output. */
export function parseVersion(output: string): Version | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(output);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), text: `${m[1]}.${m[2]}.${m[3]}` };
}

export function atLeast(version: Version, major: number, minor: number, patch: number): boolean {
  if (version.major !== major) return version.major > major;
  if (version.minor !== minor) return version.minor > minor;
  return version.patch >= patch;
}

export async function detectVersion(run: RunCommand, command: string): Promise<Version | null> {
  const result = await run(command, ["--version"], { timeoutMs: 15_000 });
  if (!result.found || result.code !== 0) return null;
  return parseVersion(`${result.stdout}\n${result.stderr}`);
}
