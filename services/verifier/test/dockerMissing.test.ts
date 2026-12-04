/**
 * Without Docker 23+ and buildx, the verifier stops before any build with one line and exit 2
 * (no report, nothing on chain), instead of reporting the skill as rejected.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DOCKER_MISSING, dockerMissing } from "../src/docker.ts";

type Answer = { exitCode: number | null; timedOut?: boolean; stdout?: string };

function fakeExec(answers: { version: Answer; buildx?: Answer }) {
  const calls: string[][] = [];
  const exec = async (_file: string, args: string[]) => {
    calls.push(args);
    const answer = args[0] === "buildx" ? (answers.buildx ?? { exitCode: 0 }) : answers.version;
    return { exitCode: answer.exitCode, timedOut: answer.timedOut ?? false, stdout: answer.stdout ?? "", stderr: "" };
  };
  return { exec, calls };
}

describe("dockerMissing", () => {
  it("is null for a daemon at 23+ with buildx, and asks the server's version", async () => {
    const fake = fakeExec({ version: { exitCode: 0, stdout: "29.1.3\n" } });
    expect(await dockerMissing({ exec: fake.exec })).toBeNull();
    expect(fake.calls).toEqual([["version", "--format", "{{.Server.Version}}"], ["buildx", "version"]]);
    expect(await dockerMissing({ exec: fakeExec({ version: { exitCode: 0, stdout: "23.0.0" } }).exec })).toBeNull();
  });

  it("names the reason: no command, no daemon, too old, unreadable, no buildx", async () => {
    expect(await dockerMissing({ exec: fakeExec({ version: { exitCode: null } }).exec })).toBe("no docker command");
    expect(await dockerMissing({ exec: fakeExec({ version: { exitCode: 1, stdout: "" } }).exec })).toBe("no Docker daemon answered");
    expect(await dockerMissing({ exec: fakeExec({ version: { exitCode: null, timedOut: true } }).exec })).toBe("no Docker daemon answered");
    expect(await dockerMissing({ exec: fakeExec({ version: { exitCode: 0, stdout: "20.10.24" } }).exec })).toBe("Docker 20.10.24 is older than 23");
    expect(await dockerMissing({ exec: fakeExec({ version: { exitCode: 0, stdout: "" } }).exec })).toBe("the Docker version could not be read");
    expect(await dockerMissing({ exec: fakeExec({ version: { exitCode: 0, stdout: "27.0.1" }, buildx: { exitCode: 1 } }).exec })).toBe("the buildx plugin is missing");
  });
});

describe("the verify CLI without Docker", () => {
  it("prints one line, exits 2 and writes no report", async () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const cli = resolve(here, "../src/cli.ts");
    const skill = resolve(here, "../../../skills/trapped-demo");
    const out = await mkdtemp(join(tmpdir(), "verifier-nodocker-"));
    const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((done) => {
      execFile(
        process.execPath,
        [cli, skill, "--dry-run", "--out", out, "--deployments", join(out, "none.json")],
        { env: { PATH: process.env.PATH ?? "", DOCKER_BINARY: join(out, "no-docker-here") }, timeout: 20_000 },
        (error, stdout, stderr) => done({ code: error ? ((error as { code?: number }).code ?? null) : 0, stdout, stderr }),
      );
    });
    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(`verify: ${DOCKER_MISSING} (no docker command)\n`);
    expect(result.stderr).not.toMatch(/rejected|at .*\.ts:\d+/);
    expect(await readdir(out)).toEqual([]);
  });
});
