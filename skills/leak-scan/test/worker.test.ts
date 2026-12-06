/**
 * The worker's command (src/cli.ts) on real folders, as the skill machine runs it: the job and the
 * files the gate writes in `/in`, the report in `/out`, the exit codes, and the manifest's limits.
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_INPUT_BYTES, MAX_INPUT_FILES, MAX_SCOPE_CHARS } from "../src/job.ts";
import type { LeakReport } from "../src/report.ts";
import { PACKAGE_DIR, readGateConfig, readManifestBytes, sealedManifest } from "./checks.ts";
import { fakes, secretParts } from "./fakes.ts";

const f = fakes(2);

describe("the manifest and the gate config agree with the worker", () => {
  it("uses the worker's limits: 20 text files of any kind (and JSON), 8 MB, a request of 300 characters, a report of 2 MiB", async () => {
    const manifest = sealedManifest(await readManifestBytes(PACKAGE_DIR));
    const [files, scope] = manifest.tool.inputs;
    // the input is named files: the gate writes files-<n><ext>, which the person's CLI maps back to the real paths
    expect(files).toEqual({ name: "files", type: "files", mediaTypes: ["text/*", "application/json"], maxCount: MAX_INPUT_FILES, maxTotalBytes: MAX_INPUT_BYTES });
    expect(scope).toEqual({ name: "scope", type: "text", maxLength: MAX_SCOPE_CHARS });
    expect(manifest.permissions.maxInputBytes).toBe(MAX_INPUT_BYTES);
    expect(manifest.tool.outputs).toEqual([{ name: "report", type: "file", mediaType: "application/json" }]);
    expect(manifest.price).toBe("0.02");
    expect(((await readGateConfig(PACKAGE_DIR)) as { outputs: { report: { maxBytes: number } } }).outputs.report.maxBytes).toBe(2 * 1024 * 1024);
  });

  it("is published by the team's creator account, the one of video-cut", async () => {
    const own = sealedManifest(await readManifestBytes(PACKAGE_DIR)).creator;
    const videoCut = sealedManifest(await readManifestBytes(join(PACKAGE_DIR, "..", "video-cut"))).creator;
    expect(own).toEqual(videoCut);
  });
});

describe("the command, from /in to /out", () => {
  const temps: string[] = [];
  afterEach(async () => {
    await Promise.all(temps.splice(0).map((d) => rm(d, { recursive: true, force: true })));
  });

  async function folders(): Promise<{ inDir: string; outDir: string }> {
    const root = await mkdtemp(join(tmpdir(), "leak-scan-worker-"));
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

  async function report(outDir: string): Promise<LeakReport> {
    return JSON.parse(await readFile(join(outDir, "report.json"), "utf8")) as LeakReport;
  }

  it("scans the files under the gate's names, whatever their extension, writes /out/report.json, exits 0, and prints counts only", async () => {
    const { inDir, outDir } = await folders();
    await writeFile(join(inDir, "files-1.ts"), `import express from "express";\nconst openai = new Client({ apiKey: "${f.openai}" });\n`);
    await writeFile(join(inDir, "files-2.env"), `DATABASE_URL=postgres://api:${f.password}@db:5432/api\nSTRIPE_SECRET=${f.stripe}\nLOG_LEVEL=debug\n`);
    await writeFile(join(inDir, "files-3.json"), JSON.stringify({ accountId: "0.0.1234", privateKey: f.derEd25519 }, null, 2));
    await writeFile(join(inDir, "files-4.tsx"), "export const App = () => null;\n");
    await writeFile(join(inDir, "files-5.txt"), `notes: rotate ${f.aws} after the demo\n`);
    await writeFile(join(inDir, "job.json"), JSON.stringify({ files: ["files-1.ts", "files-2.env", "files-3.json", "files-4.tsx", "files-5.txt"], scope: "" }));
    const result = await run(inDir, outDir);
    expect(result.code).toBe(0);
    expect(await readdir(outDir)).toEqual(["report.json"]);
    const r = await report(outDir);
    expect(r.findings.map((x) => [x.file, x.line, x.kind])).toEqual([
      ["files-1.ts", 2, "openai-style-key"],
      ["files-2.env", 1, "url-credentials"],
      ["files-2.env", 2, "stripe-key"],
      ["files-3.json", 3, "hedera-der-key"],
      ["files-5.txt", 1, "aws-access-key"],
    ]);
    expect(r.summary).toMatchObject({ findings: 5, secrets: 5, filesScanned: 5, filesWithFindings: 4, skipped: 0 });
    expect(r.inputs.every((i) => i.as === "file")).toBe(true);
    // the output never holds a secret, and the command's own output holds no name nor content
    const text = await readFile(join(outDir, "report.json"), "utf8");
    for (const part of secretParts(f)) expect(text).not.toContain(part);
    expect(result.stdout).toBe("report.json written: 5 findings in 5 files\n");
  });

  it("scans a bundle of a larger folder, with its relative paths", async () => {
    const { inDir, outDir } = await folders();
    const bundle = {
      "api/.env": `DATABASE_URL=postgres://api:${f.password}@db:5432/api\n`,
      "api/src/server.ts": `const openai = new Client({ apiKey: "${f.openai}" });\n`,
      "web/src/app.tsx": "export const App = () => null;\n",
    };
    await writeFile(join(inDir, "files-1.json"), JSON.stringify(bundle));
    await writeFile(join(inDir, "job.json"), JSON.stringify({ files: ["files-1.json"] }));
    expect((await run(inDir, outDir)).code).toBe(0);
    const r = await report(outDir);
    expect(r.findings.map((x) => [x.file, x.line, x.kind])).toEqual([
      ["api/.env", 1, "url-credentials"],
      ["api/src/server.ts", 1, "openai-style-key"],
    ]);
    expect(r.inputs).toEqual([{ file: "files-1.json", as: "bundle", files: 3 }]);
  });

  it("applies the person's request, and runs on the verifier's own inputs (a markdown file, a short text)", async () => {
    const { inDir, outDir } = await folders();
    await writeFile(join(inDir, "files-1.json"), JSON.stringify({ "backend/config.yaml": `password: ${f.password}\n`, "tests/fixtures.yaml": `password: ${f.password}\n` }));
    await writeFile(join(inDir, "files-2.env"), `API_TOKEN=${f.random40}\n`);
    await writeFile(join(inDir, "files-3.md"), `token: ${f.random40}\n`);
    await writeFile(join(inDir, "job.json"), JSON.stringify({ files: ["files-1.json", "files-2.env", "files-3.md"], scope: "only the backend and .env files, skip tests" }));
    expect((await run(inDir, outDir)).code).toBe(0);
    const r = await report(outDir);
    expect(r.findings.map((x) => x.file)).toEqual(["backend/config.yaml", "files-2.env"]);
    expect(r.scope).toEqual({ include: ["backend", ".env"], exclude: ["tests"], unmatched: [] });

    const verifier = await folders();
    await writeFile(join(verifier.inDir, "files.md"), "# Test input\n\nA short document written by the verifier for the network-less test run.\n");
    await writeFile(join(verifier.inDir, "job.json"), JSON.stringify({ files: ["files.md"], scope: "Test input." }));
    expect((await run(verifier.inDir, verifier.outDir)).code).toBe(0);
    expect((await report(verifier.outDir)).summary).toMatchObject({ findings: 0, filesScanned: 1, lines: 3 });
  });

  it("skips binary files and reports them; a scan where every file is skipped is still done", async () => {
    const { inDir, outDir } = await folders();
    await writeFile(join(inDir, "files-1.txt"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]));
    await writeFile(join(inDir, "job.json"), JSON.stringify({ files: ["files-1.txt"] }));
    expect((await run(inDir, outDir)).code).toBe(0);
    expect((await report(outDir)).skipped).toEqual([{ file: "files-1.txt", reason: "binary", bytes: 9 }]);
  });

  const refusals: Array<[string, (inDir: string) => Promise<void>]> = [
    ["no job", async () => {}],
    ["a job that is not JSON", async (d) => writeFile(join(d, "job.json"), "{")],
    ["no files", async (d) => writeFile(join(d, "job.json"), JSON.stringify({ files: [] }))],
    ["more than 20 files", async (d) => {
      const names = Array.from({ length: MAX_INPUT_FILES + 1 }, (_, i) => `files-${i + 1}.txt`);
      for (const name of names) await writeFile(join(d, name), "a");
      await writeFile(join(d, "job.json"), JSON.stringify({ files: names }));
    }],
    ["a file named twice", async (d) => {
      await writeFile(join(d, "files-1.txt"), "a");
      await writeFile(join(d, "job.json"), JSON.stringify({ files: ["files-1.txt", "files-1.txt"] }));
    }],
    ["a name outside /in", async (d) => writeFile(join(d, "job.json"), JSON.stringify({ files: ["../secret.txt"] }))],
    ["the job itself as a file", async (d) => writeFile(join(d, "job.json"), JSON.stringify({ files: ["job.json"] }))],
    ["a missing file", async (d) => writeFile(join(d, "job.json"), JSON.stringify({ files: ["files-1.txt"] }))],
    ["a link", async (d) => {
      await symlink(join(PACKAGE_DIR, "README.md"), join(d, "files-1.txt"));
      await writeFile(join(d, "job.json"), JSON.stringify({ files: ["files-1.txt"] }));
    }],
    ["a folder", async (d) => {
      await mkdir(join(d, "files-1.txt"));
      await writeFile(join(d, "job.json"), JSON.stringify({ files: ["files-1.txt"] }));
    }],
    ["inputs over 8 MB in all", async (d) => {
      await writeFile(join(d, "files-1.txt"), "a".repeat(MAX_INPUT_BYTES / 2));
      await writeFile(join(d, "files-2.txt"), "a".repeat(MAX_INPUT_BYTES / 2 + 1));
      await writeFile(join(d, "job.json"), JSON.stringify({ files: ["files-1.txt", "files-2.txt"] }));
    }],
    ["a request over 300 characters", async (d) => {
      await writeFile(join(d, "files-1.txt"), "a");
      await writeFile(join(d, "job.json"), JSON.stringify({ files: ["files-1.txt"], scope: "x".repeat(MAX_SCOPE_CHARS + 1) }));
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
    await writeFile(join(inDir, "files-1.txt"), "a b c");
    await writeFile(join(inDir, "job.json"), JSON.stringify({ files: ["files-1.txt"] }));
    const target = join(inDir, "target.txt");
    await writeFile(target, "keep");
    await symlink(target, join(outDir, "report.json"));
    expect((await run(inDir, outDir)).code).toBe(1);
    expect(await readFile(target, "utf8")).toBe("keep");
  });

  it("scans the largest input (8 MB, 200 files) well within its time limit", async () => {
    const { inDir, outDir } = await folders();
    const filler = `${"const value = compute(input, options); // ordinary code\n".repeat(680)}`;
    const files = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`pkg${i % 10}/src/file${i}.ts`, `${filler}export const k${i} = "${f.pick(40, "BCDFGHJKLMNPQRSTVWZbcdfghjkmnpqrstvwz23456789")}";\n`]));
    const text = JSON.stringify(files);
    expect(text.length).toBeGreaterThan(7_500_000);
    expect(text.length).toBeLessThanOrEqual(MAX_INPUT_BYTES);
    await writeFile(join(inDir, "files-1.json"), text);
    await writeFile(join(inDir, "job.json"), JSON.stringify({ files: ["files-1.json"] }));
    const started = performance.now();
    expect((await run(inDir, outDir)).code).toBe(0);
    expect(performance.now() - started).toBeLessThan(15_000);
    expect((await report(outDir)).summary).toMatchObject({ filesScanned: 200, findings: 200, secrets: 200 });
  }, 30_000);
});
