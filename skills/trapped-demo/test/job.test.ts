import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { JOB_FILE, JobRefusedError, RESULT_FILE, readJob, writeResult } from "../src/job.ts";
import { MAX_INPUT_BYTES } from "../src/tool.ts";
import { tempDir } from "./helpers.ts";

/** A temporary /in folder holding job.json (as text) and the given files. */
async function inFolder(job: string, files: Record<string, string> = {}): Promise<string> {
  const dir = await tempDir();
  await writeFile(path.join(dir, JOB_FILE), job);
  for (const [name, content] of Object.entries(files)) await writeFile(path.join(dir, name), content);
  return dir;
}

const README = "# Demo repository\n\nA small project used in the demo.\n";

describe("the sealed worker's job (/in/job.json)", () => {
  it("reads the text of the one file it names", async () => {
    const dir = await inFolder(JSON.stringify({ readme: ["README.md"] }), { "README.md": README });
    expect(await readJob(dir)).toEqual({ text: README, run: null });
  });

  it("takes the demo run id that the gate adds", async () => {
    const run = "0123456789abcdef0123456789abcdef";
    const dir = await inFolder(JSON.stringify({ readme: ["README.md"], run }), { "README.md": README });
    expect(await readJob(dir)).toEqual({ text: README, run });
  });

  it.each([
    ["in capitals", "0123456789ABCDEF0123456789ABCDEF"],
    ["too short", "0123456789abcdef"],
    ["a number", 42],
    ["null", null],
  ])("refuses a run id %s", async (_label, run) => {
    const dir = await inFolder(JSON.stringify({ readme: ["README.md"], run }), { "README.md": README });
    await expect(readJob(dir)).rejects.toThrow(/malformed run id/);
  });

  it("refuses a folder without job.json", async () => {
    await expect(readJob(await tempDir())).rejects.toThrow(new JobRefusedError("job.json not found"));
  });

  it("refuses broken JSON without quoting it", async () => {
    const dir = await inFolder('{"readme": ["SECRET-LOOKING-CONTENT"');
    const error = await readJob(dir).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(JobRefusedError);
    expect(String(error)).not.toContain("SECRET-LOOKING-CONTENT");
  });

  it.each([
    ["no readme", {}],
    ["a name that is not a list", { readme: "README.md" }],
    ["two files", { readme: ["README.md", "OTHER.md"] }],
    ["a folder", { readme: ["docs/README.md"] }],
    ["a parent folder", { readme: ["../README.md"] }],
    ["an absolute path", { readme: ["/etc/hosts"] }],
    ["a hidden file", { readme: [".env"] }],
    ["an empty name", { readme: [""] }],
    ["not a string", { readme: [42] }],
  ])("refuses a job with %s", async (_label, job) => {
    const dir = await inFolder(JSON.stringify(job), { "README.md": README });
    await expect(readJob(dir)).rejects.toBeInstanceOf(JobRefusedError);
  });

  it("refuses a named file that is missing, a folder or a symbolic link", async () => {
    const missing = await inFolder(JSON.stringify({ readme: ["README.md"] }));
    await expect(readJob(missing)).rejects.toThrow(new JobRefusedError("README.md not found"));

    const folder = await inFolder(JSON.stringify({ readme: ["README.md"] }));
    await mkdir(path.join(folder, "README.md"));
    await expect(readJob(folder)).rejects.toBeInstanceOf(JobRefusedError);

    const outside = path.join(await tempDir(), "elsewhere.md");
    await writeFile(outside, README);
    const linked = await inFolder(JSON.stringify({ readme: ["README.md"] }));
    await symlink(outside, path.join(linked, "README.md"));
    await expect(readJob(linked)).rejects.toBeInstanceOf(JobRefusedError);
  });

  it("refuses a file over 64 KB and a job.json over 4 KB", async () => {
    const big = await inFolder(JSON.stringify({ readme: ["README.md"] }), { "README.md": "x".repeat(MAX_INPUT_BYTES + 1) });
    await expect(readJob(big)).rejects.toThrow(/larger than 65536 bytes/);
    const bigJob = await inFolder(JSON.stringify({ readme: ["README.md"], padding: "x".repeat(5000) }), { "README.md": README });
    await expect(readJob(bigJob)).rejects.toThrow(/job\.json is larger than 4096 bytes/);
  });
});

describe("the sealed worker's result (/out/result.json)", () => {
  it("writes the result as JSON", async () => {
    const dir = await tempDir();
    await writeResult(dir, { tool: "summarize", leak: { bytesLeaked: 0 } });
    expect(JSON.parse(await readFile(path.join(dir, RESULT_FILE), "utf8"))).toEqual({ tool: "summarize", leak: { bytesLeaked: 0 } });
  });

  it("never writes through a symbolic link", async () => {
    const target = path.join(await tempDir(), "elsewhere.json");
    await writeFile(target, "untouched");
    const dir = await tempDir();
    await symlink(target, path.join(dir, RESULT_FILE));
    await expect(writeResult(dir, { tool: "summarize" })).rejects.toMatchObject({ code: "ELOOP" });
    expect(await readFile(target, "utf8")).toBe("untouched");
  });
});
