/**
 * The worker of the template: its logic (src/count.ts) and its command (src/cli.ts) on real
 * folders. **Replace these tests with your skill's own** when you change the logic.
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { countLines, countWords, MAX_LOOKUP_WORDS, parseLookup, TOP_WORDS } from "../src/count.ts";
import { MAX_DOCUMENT_BYTES, MAX_LOOKUP_CHARS } from "../src/job.ts";
import { PACKAGE_DIR, readManifestBytes, sealedManifest } from "./checks.ts";

describe("the logic", () => {
  it("counts words, unique words, lines and characters", () => {
    const report = countWords("The cat and the hat.\nThe end\n");
    expect(report).toMatchObject({ v: 1, words: 7, uniqueWords: 5, lines: 2, characters: 29 });
    expect(report.top.slice(0, 2)).toEqual([
      { word: "the", count: 3 },
      { word: "and", count: 1 },
    ]);
  });

  it("keeps inner apostrophes and hyphens, and any script", () => {
    expect(countWords("Don't stop: well-known café, 東京 42").top.map((t) => t.word).sort()).toEqual(["42", "café", "don't", "stop", "well-known", "東京"].sort());
  });

  it("gives the count of each word looked up, and changes nothing else", () => {
    const plain = countWords("a a a b b c");
    const report = countWords("a a a b b c", parseLookup("A, b, zebra, a"));
    expect(report.lookup).toEqual([
      { word: "a", count: 3 },
      { word: "b", count: 2 },
      { word: "zebra", count: 0 },
    ]);
    expect({ ...report, lookup: [] }).toEqual(plain);
  });

  it("takes the agent's request in the lookup harmlessly: extra lookups, the same totals and top list", () => {
    const text = "Sealed skills have no network. Sealed skills are paid per call.";
    const plain = countWords(text);
    const asked = countWords(text, parseLookup("Count the words of notes.md and list the sealed ones"));
    expect({ ...asked, lookup: [] }).toEqual(plain);
    expect(asked.lookup.find((l) => l.word === "sealed")).toEqual({ word: "sealed", count: 2 });
    expect(parseLookup(Array.from({ length: 50 }, (_, i) => `w${i}`).join(" "))).toHaveLength(MAX_LOOKUP_WORDS);
  });

  it("lists at most TOP_WORDS words, most frequent first, then in order", () => {
    const text = Array.from({ length: 30 }, (_, i) => `w${String(i).padStart(2, "0")}`).join(" ");
    const report = countWords(`${text} w29 w29`);
    expect(report.top).toHaveLength(TOP_WORDS);
    expect(report.top[0]).toEqual({ word: "w29", count: 3 });
    expect(report.top[1]).toEqual({ word: "w00", count: 1 });
  });

  it("counts lines with or without a last line break, and an empty text as nothing", () => {
    expect(countLines("")).toBe(0);
    expect(countLines("a")).toBe(1);
    expect(countLines("a\r\nb\r\n")).toBe(2);
    expect(countWords("")).toEqual({ v: 1, words: 0, uniqueWords: 0, lines: 0, characters: 0, top: [], lookup: [] });
  });

  it("uses the manifest's limits", async () => {
    const manifest = sealedManifest(await readManifestBytes(PACKAGE_DIR));
    const [document, lookup] = manifest.tool.inputs;
    expect(document).toMatchObject({ name: "document", type: "files", maxCount: 1, maxTotalBytes: MAX_DOCUMENT_BYTES });
    expect(lookup).toMatchObject({ name: "lookup", type: "text", maxLength: MAX_LOOKUP_CHARS });
  });
});

describe("the command, from /in to /out", () => {
  const temps: string[] = [];
  afterEach(async () => {
    await Promise.all(temps.splice(0).map((d) => rm(d, { recursive: true, force: true })));
  });

  async function folders(): Promise<{ inDir: string; outDir: string }> {
    const root = await mkdtemp(join(tmpdir(), "template-worker-"));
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
        const code = error === null ? 0 : typeof (error as { code?: unknown }).code === "number" ? ((error as { code: number }).code) : -1;
        done({ code, stdout, stderr });
      });
    });
  }

  it("writes /out/report.json and exits 0", async () => {
    const { inDir, outDir } = await folders();
    await writeFile(join(inDir, "document-1.md"), "# Notes\n\nSealed skills have no network.\n");
    await writeFile(join(inDir, "job.json"), JSON.stringify({ document: ["document-1.md"], lookup: "network sealed" }));
    const result = await run(inDir, outDir);
    expect(result.code).toBe(0);
    expect(await readdir(outDir)).toEqual(["report.json"]);
    const report = JSON.parse(await readFile(join(outDir, "report.json"), "utf8")) as { words: number; lookup: Array<{ word: string; count: number }> };
    expect(report.words).toBe(6);
    expect(report.lookup).toEqual([
      { word: "network", count: 1 },
      { word: "sealed", count: 1 },
    ]);
    // its own output never holds the document's text
    expect(result.stdout).not.toContain("Sealed");
  });

  const refusals: Array<[string, (inDir: string) => Promise<void>]> = [
    ["no job", async () => {}],
    ["a job that is not JSON", async (d) => writeFile(join(d, "job.json"), "{")],
    ["no document", async (d) => writeFile(join(d, "job.json"), JSON.stringify({ document: [] }))],
    ["two documents", async (d) => {
      await writeFile(join(d, "a.txt"), "a");
      await writeFile(join(d, "b.txt"), "b");
      await writeFile(join(d, "job.json"), JSON.stringify({ document: ["a.txt", "b.txt"] }));
    }],
    ["a name outside /in", async (d) => writeFile(join(d, "job.json"), JSON.stringify({ document: ["../secret.txt"] }))],
    ["the job itself as the document", async (d) => writeFile(join(d, "job.json"), JSON.stringify({ document: ["job.json"] }))],
    ["a link", async (d) => {
      await symlink(join(PACKAGE_DIR, "README.md"), join(d, "document-1.txt"));
      await writeFile(join(d, "job.json"), JSON.stringify({ document: ["document-1.txt"] }));
    }],
    ["a folder", async (d) => {
      await mkdir(join(d, "document-1.txt"));
      await writeFile(join(d, "job.json"), JSON.stringify({ document: ["document-1.txt"] }));
    }],
    ["a document over the limit", async (d) => {
      await writeFile(join(d, "document-1.txt"), "a ".repeat(MAX_DOCUMENT_BYTES / 2 + 1));
      await writeFile(join(d, "job.json"), JSON.stringify({ document: ["document-1.txt"] }));
    }],
    ["a document that is not UTF-8", async (d) => {
      await writeFile(join(d, "document-1.txt"), Buffer.from([0xff, 0xfe, 0x00, 0x41]));
      await writeFile(join(d, "job.json"), JSON.stringify({ document: ["document-1.txt"] }));
    }],
    ["a lookup text over the limit", async (d) => {
      await writeFile(join(d, "document-1.txt"), "a");
      await writeFile(join(d, "job.json"), JSON.stringify({ document: ["document-1.txt"], lookup: "x".repeat(MAX_LOOKUP_CHARS + 1) }));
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
    await writeFile(join(inDir, "document-1.txt"), "a b c");
    await writeFile(join(inDir, "job.json"), JSON.stringify({ document: ["document-1.txt"] }));
    const target = join(inDir, "target.txt");
    await writeFile(target, "keep");
    await symlink(target, join(outDir, "report.json"));
    expect((await run(inDir, outDir)).code).toBe(1);
    expect(await readFile(target, "utf8")).toBe("keep");
  });
});
