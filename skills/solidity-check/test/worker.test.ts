/**
 * The worker's command on real folders, as the sealed machine runs it: `/in` (the gate's file
 * names and `job.json`) to `/out/report.json`; exit 0 done, 2 refused (not charged), 1 failed.
 */
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_FILES, MAX_FOCUS_CHARS, MAX_SOURCES_BYTES } from "../src/job.ts";
import { PACKAGE_DIR, readManifestBytes, sealedManifest } from "./checks.ts";

const FIXTURES = join(import.meta.dirname, "fixtures");

describe("the manifest's limits are the worker's", () => {
  it("files: up to 20 text files of any text type, 4 MiB in all; focus: 500 characters", async () => {
    const manifest = sealedManifest(await readManifestBytes(PACKAGE_DIR));
    const [files, focus] = manifest.tool.inputs;
    expect(files).toMatchObject({ name: "files", type: "files", mediaTypes: ["text/*"], maxCount: MAX_FILES, maxTotalBytes: MAX_SOURCES_BYTES });
    expect(focus).toMatchObject({ name: "focus", type: "text", maxLength: MAX_FOCUS_CHARS });
    expect(manifest.permissions.maxInputBytes).toBe(MAX_SOURCES_BYTES);
    expect(manifest.price).toBe("0.03");
    expect(manifest.tool.outputs).toEqual([{ name: "report", type: "file", mediaType: "application/json" }]);
  });
});

describe("the command, from /in to /out", () => {
  const temps: string[] = [];
  afterEach(async () => {
    await Promise.all(temps.splice(0).map((d) => rm(d, { recursive: true, force: true })));
  });

  async function folders(): Promise<{ inDir: string; outDir: string }> {
    const root = await mkdtemp(join(tmpdir(), "solidity-check-worker-"));
    temps.push(root);
    const inDir = join(root, "in");
    const outDir = join(root, "out");
    await mkdir(inDir);
    await mkdir(outDir);
    return { inDir, outDir };
  }

  function run(inDir: string, outDir: string, args = ["--in", inDir, "--out", outDir]): Promise<{ code: number; stdout: string; stderr: string }> {
    return new Promise((done) => {
      execFile(process.execPath, [join(PACKAGE_DIR, "src", "cli.ts"), ...args], { env: { PATH: process.env.PATH ?? "" } }, (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof (error as { code?: unknown }).code === "number" ? (error as { code: number }).code : -1;
        done({ code, stdout, stderr });
      });
    });
  }

  type Report = { counts: Record<string, number>; findings: Array<{ id: string; file: string; focus: boolean }>; files: { read: Array<{ path: string }>; skipped: Array<{ path: string; reason: string }> } };
  const report = async (outDir: string) => JSON.parse(await readFile(join(outDir, "report.json"), "utf8")) as Report;

  it("checks the gate's files and writes /out/report.json (exit 0), each finding under the gate's file name, never printing the code", async () => {
    const { inDir, outDir } = await folders();
    await copyFile(join(FIXTURES, "vulnerable", "Vault.sol"), join(inDir, "files-1.sol"));
    await copyFile(join(FIXTURES, "safe", "SafeVault.sol"), join(inDir, "files-2.sol"));
    await writeFile(join(inDir, "job.json"), JSON.stringify({ files: ["files-1.sol", "files-2.sol"], focus: "focus on the vault" }));
    const result = await run(inDir, outDir);
    expect(result.code).toBe(0);
    expect(await readdir(outDir)).toEqual(["report.json"]);
    const r = await report(outDir);
    expect(r.files.read.map((f) => f.path)).toEqual(["files-1.sol", "files-2.sol"]);
    expect(r.counts).toEqual({ high: 5, medium: 3, low: 4, info: 2, total: 14 });
    expect(r.findings.every((f) => f.file === "files-1.sol" && f.focus)).toBe(true);
    expect(result.stdout).toBe("report.json written: 2 sources, 14 findings\n");
  });

  it("reads a standard JSON input sent as text, with its paths", async () => {
    const { inDir, outDir } = await folders();
    const content = await readFile(join(FIXTURES, "vulnerable", "Vault.sol"), "utf8");
    await writeFile(join(inDir, "files-1.txt"), JSON.stringify({ language: "Solidity", sources: { "contracts/core/Vault.sol": { content } } }));
    await writeFile(join(inDir, "job.json"), JSON.stringify({ files: ["files-1.txt"] }));
    expect((await run(inDir, outDir)).code).toBe(0);
    expect(new Set((await report(outDir)).findings.map((f) => f.file))).toEqual(new Set(["contracts/core/Vault.sol"]));
  });

  it("answers the verifier's own test input (a short markdown text): exit 0, nothing read, the file listed as skipped", async () => {
    const { inDir, outDir } = await folders();
    await writeFile(join(inDir, "files.md"), "# Test input\n\nA short document written by the verifier for the network-less test run.\n");
    await writeFile(join(inDir, "job.json"), JSON.stringify({ files: ["files.md"], focus: "Test input." }));
    expect((await run(inDir, outDir)).code).toBe(0);
    const r = await report(outDir);
    expect(r.counts.total).toBe(0);
    expect(r.files.skipped.map((s) => s.path)).toEqual(["files.md"]);
  });

  it("lists a file that is not UTF-8 as skipped, and still checks the others", async () => {
    const { inDir, outDir } = await folders();
    await writeFile(join(inDir, "files-1.txt"), Buffer.from([0xff, 0xfe, 0x00, 0x41]));
    await copyFile(join(FIXTURES, "vulnerable", "OldToken.sol"), join(inDir, "files-2.txt"));
    await writeFile(join(inDir, "job.json"), JSON.stringify({ files: ["files-1.txt", "files-2.txt"] }));
    expect((await run(inDir, outDir)).code).toBe(0);
    const r = await report(outDir);
    expect(r.files.skipped).toEqual([{ path: "files-1.txt", from: "files-1.txt", reason: "not UTF-8 text" }]);
    expect(r.files.read.map((f) => f.path)).toEqual(["files-2.txt"]);
  });

  const refusals: Array<[string, (inDir: string) => Promise<void>]> = [
    ["no job", async () => {}],
    ["a job that is not JSON", async (d) => writeFile(join(d, "job.json"), "{")],
    ["no source", async (d) => writeFile(join(d, "job.json"), JSON.stringify({ files: [] }))],
    [`more than ${MAX_FILES} files`, async (d) => {
      const names = Array.from({ length: MAX_FILES + 1 }, (_, i) => `files-${i + 1}.sol`);
      for (const n of names) await writeFile(join(d, n), "contract A {}");
      await writeFile(join(d, "job.json"), JSON.stringify({ files: names }));
    }],
    ["a file named twice", async (d) => {
      await writeFile(join(d, "files-1.txt"), "contract A {}");
      await writeFile(join(d, "job.json"), JSON.stringify({ files: ["files-1.txt", "files-1.txt"] }));
    }],
    ["a name outside /in", async (d) => writeFile(join(d, "job.json"), JSON.stringify({ files: ["../secret.txt"] }))],
    ["the job itself as a source", async (d) => writeFile(join(d, "job.json"), JSON.stringify({ files: ["job.json"] }))],
    ["a missing file", async (d) => writeFile(join(d, "job.json"), JSON.stringify({ files: ["files-1.txt"] }))],
    ["a link", async (d) => {
      await symlink(join(FIXTURES, "safe", "SafeVault.sol"), join(d, "files-1.txt"));
      await writeFile(join(d, "job.json"), JSON.stringify({ files: ["files-1.txt"] }));
    }],
    ["a folder", async (d) => {
      await mkdir(join(d, "files-1.txt"));
      await writeFile(join(d, "job.json"), JSON.stringify({ files: ["files-1.txt"] }));
    }],
    ["files over the limit together", async (d) => {
      await writeFile(join(d, "files-1.txt"), "a".repeat(MAX_SOURCES_BYTES / 2));
      await writeFile(join(d, "files-2.txt"), "b".repeat(MAX_SOURCES_BYTES / 2 + 1));
      await writeFile(join(d, "job.json"), JSON.stringify({ files: ["files-1.txt", "files-2.txt"] }));
    }],
    ["a focus text over the limit", async (d) => {
      await writeFile(join(d, "files-1.txt"), "contract A {}");
      await writeFile(join(d, "job.json"), JSON.stringify({ files: ["files-1.txt"], focus: "x".repeat(MAX_FOCUS_CHARS + 1) }));
    }],
  ];

  for (const [name, prepare] of refusals) {
    it(`refuses ${name}: exit 2, nothing written`, async () => {
      const { inDir, outDir } = await folders();
      await prepare(inDir);
      const result = await run(inDir, outDir);
      expect(result.code).toBe(2);
      expect(await readdir(outDir)).toEqual([]);
    });
  }

  it("refuses bad arguments with exit 2", async () => {
    const { inDir, outDir } = await folders();
    expect((await run(inDir, outDir, ["--in", inDir])).code).toBe(2);
    expect((await run(inDir, outDir, ["--in", inDir, "--out", outDir, "--extra"])).code).toBe(2);
  });

  it("never writes over a file or through a link in /out (exit 1)", async () => {
    const { inDir, outDir } = await folders();
    await writeFile(join(inDir, "files-1.txt"), "pragma solidity 0.8.28; contract A {}");
    await writeFile(join(inDir, "job.json"), JSON.stringify({ files: ["files-1.txt"] }));
    const target = join(inDir, "target.txt");
    await writeFile(target, "keep");
    await symlink(target, join(outDir, "report.json"));
    expect((await run(inDir, outDir)).code).toBe(1);
    expect(await readFile(target, "utf8")).toBe("keep");
  });
});
