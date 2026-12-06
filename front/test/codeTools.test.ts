// Les outils de code du chat, comme ceux des assistants du terminal, sur un faux dossier en mémoire : glob (les motifs,
// les dossiers ignorés, le plafond), grep (expression, texte exact, casse, filtre de fichiers, sous-dossier, plafonds,
// expression fausse), read_file par plage de lignes, le dossier lu en mémoire (sans écriture) ; la liste du plan ; la
// ligne d'outil et ce que coûte la conversation.
import { describe, expect, it } from "vitest";
import { GLOB_MAX, GREP_MAX, GREP_PER_FILE, READ_DEFAULT_LINES, READ_TOOLS, dirSource, folderSource, glob, globToRegExp, grep, readFile, riskyRegExp, runCodeTool } from "@/ai/codeTools";
import { PLAN_TOOL, parsePlan, planSummary, planText } from "@/ai/plan";
import { conversationCost, detailText, toolArg, toolRow } from "@/ai/transcript";
import { readFolder } from "@/ai/folder";
import { fakeDir, type Tree } from "./fakeDir";

const project = (): Tree => ({
  src: { "main.ts": "export const main = () => 42;\n// TODO: tidy\n", "util.ts": "export function add(a: number, b: number) {\n  return a + b;\n}\n", lib: { "deep.tsx": "export const Deep = () => <div>TODO deep</div>;\n" } },
  "README.md": "# demo\nTODO: write the docs\n",
  "notes.txt": "nothing here\n",
  node_modules: { pkg: { "index.ts": "TODO in a dependency\n" } },
  ".git": { HEAD: "ref: refs/heads/main\n" },
  dist: { "main.js": "TODO built\n" },
  ".env": "SECRET=TODO\n",
  "pnpm-lock.yaml": "TODO lock\n",
  "logo.png": new Uint8Array([137, 80, 78, 71, 0, 0, 1]),
});
const src = () => dirSource(fakeDir("demo", project()));
const json = (r: { content: string }) => JSON.parse(r.content) as Record<string, unknown>;

describe("glob", () => {
  it("turns patterns into expressions: a name at any depth, **, {a,b}, ? and [ab]", () => {
    const t = (p: string, path: string) => globToRegExp(p).test(path);
    expect(t("*.ts", "a.ts")).toBe(true);
    expect(t("*.ts", "src/deep/a.ts")).toBe(true);
    expect(t("*.ts", "a.tsx")).toBe(false);
    expect(t("src/*.ts", "src/a.ts")).toBe(true);
    expect(t("src/*.ts", "src/x/a.ts")).toBe(false);
    expect(t("src/**/*.ts", "src/a.ts")).toBe(true);
    expect(t("src/**/*.ts", "src/x/y/a.ts")).toBe(true);
    expect(t("src/**/*.ts", "lib/a.ts")).toBe(false);
    expect(t("**/*.{ts,tsx}", "src/lib/deep.tsx")).toBe(true);
    expect(t("?.md", "a.md")).toBe(true);
    expect(t("[ab].md", "b.md")).toBe(true);
    expect(t("[ab].md", "c.md")).toBe(false);
    expect(t("src/**", "src/x/y.ts")).toBe(true);
  });

  it("finds files by pattern, sorted, never in node_modules, .git, build output, secrets, lockfiles or binaries", async () => {
    const r = await glob(src(), JSON.stringify({ pattern: "**/*" }));
    expect(json(r).files).toEqual(["notes.txt", "README.md", "src/lib/deep.tsx", "src/main.ts", "src/util.ts"]);
    expect(r.summary).toBe("5 files");
    const ts = await glob(src(), JSON.stringify({ pattern: "*.ts" }));
    expect(json(ts).files).toEqual(["src/main.ts", "src/util.ts"]);
    const scoped = await glob(src(), JSON.stringify({ pattern: "*.tsx", path: "src/lib" }));
    expect(json(scoped)).toMatchObject({ count: 1, files: ["src/lib/deep.tsx"], path: "src/lib" });
    expect(json(await glob(src(), JSON.stringify({ pattern: "*", path: "../x" }))).error).toMatch(/\.\./);
    expect(json(await glob(src(), "{}")).error).toMatch(/pattern/);
  });

  it(`stops at ${GLOB_MAX} paths and says so`, async () => {
    const many: Tree = {};
    for (let i = 0; i < 250; i++) many[`f${String(i).padStart(3, "0")}.ts`] = "x\n";
    const r = json(await glob(dirSource(fakeDir("many", many)), JSON.stringify({ pattern: "*.ts" })));
    expect(r.count).toBe(250);
    expect((r.files as string[]).length).toBe(GLOB_MAX);
    expect(r.truncated).toMatch(/first 200/);
  });
});

describe("grep", () => {
  it("returns path:line: text for a regular expression, only in the folder's own text files", async () => {
    const r = await grep(src(), JSON.stringify({ pattern: "TODO" }));
    expect(json(r).matches).toEqual(["README.md:2: TODO: write the docs", "src/lib/deep.tsx:1: export const Deep = () => <div>TODO deep</div>;", "src/main.ts:2: // TODO: tidy"]);
    expect(r.summary).toBe("3 matches in 3 files");
    const re = await grep(src(), JSON.stringify({ pattern: "function \\w+\\(" }));
    expect(json(re).matches).toEqual(["src/util.ts:1: export function add(a: number, b: number) {"]);
  });

  it("searches an exact text, ignores case, filters by glob and by sub-folder", async () => {
    expect(json(await grep(src(), JSON.stringify({ pattern: "a + b", literal: true }))).matches).toEqual(["src/util.ts:2: return a + b;"]);
    expect(json(await grep(src(), JSON.stringify({ pattern: "todo", ignore_case: true, glob: "*.ts" }))).matches).toEqual(["src/main.ts:2: // TODO: tidy"]);
    expect(json(await grep(src(), JSON.stringify({ pattern: "TODO", path: "src/lib" }))).matches).toEqual(["src/lib/deep.tsx:1: export const Deep = () => <div>TODO deep</div>;"]);
    const none = await grep(src(), JSON.stringify({ pattern: "nowhere-to-be-found" }));
    expect(none.summary).toBe("no match");
  });

  it("refuses a bad expression with a way out, and keeps to its caps", async () => {
    const bad = await grep(src(), JSON.stringify({ pattern: "a(" }));
    expect(bad.ok).toBe(false);
    expect(json(bad).error).toMatch(/literal: true/);
    const big: Tree = {};
    for (let f = 0; f < 8; f++) big[`f${f}.txt`] = Array.from({ length: 30 }, (_, i) => `hit ${i}`).join("\n");
    const r = json(await grep(dirSource(fakeDir("big", big)), JSON.stringify({ pattern: "hit" })));
    expect(r.count).toBe(GREP_MAX);
    expect((r.matches as string[]).filter((m) => m.startsWith("f0.txt:")).length).toBe(GREP_PER_FILE);
    expect(r.truncated).toMatch(/stopped at 100 lines/);
  });
});

describe("read_file", () => {
  const lines = Array.from({ length: 1000 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
  const long = () => dirSource(fakeDir("long", { "big.txt": lines, "small.ts": "a\nb\n" }));

  it("reads a whole small file, or a range of lines with the total and how to read on", async () => {
    const whole = await readFile(long(), JSON.stringify({ path: "small.ts" }));
    expect(json(whole)).toMatchObject({ path: "small.ts", totalLines: 2, firstLine: 1, lastLine: 2, text: "a\nb\n" });
    expect(whole.summary).toBe("2 lines");
    const first = json(await readFile(long(), JSON.stringify({ path: "big.txt" })));
    expect(first).toMatchObject({ firstLine: 1, lastLine: READ_DEFAULT_LINES, totalLines: 1000 });
    expect(first.more).toMatch(/offset 401/);
    const range = await readFile(long(), JSON.stringify({ path: "big.txt", offset: "10", limit: 3 }));
    expect(json(range).text).toBe("line 10\nline 11\nline 12\n");
    expect(range.summary).toBe("lines 10-12 of 1000");
    expect(json(await readFile(long(), JSON.stringify({ path: "big.txt", offset: 2000 }))).error).toMatch(/past its end/);
    expect(json(await readFile(src(), JSON.stringify({ path: ".env" }))).error).toMatch(/secrets/);
    expect(json(await readFile(src(), JSON.stringify({ path: "node_modules/pkg/index.ts" }))).error).toMatch(/ignored folder/);
  });

  it("works the same on a folder read in memory (a browser without write access), with paths relative to the folder", async () => {
    const b = (text: string) => new Blob([text]);
    const pick = (path: string, text: string) => ({ name: path.split("/").pop()!, size: b(text).size, webkitRelativePath: path, slice: (x?: number, y?: number) => b(text).slice(x, y) });
    const f = await readFolder([pick("proj/src/a.ts", "const a = 1; // TODO\n"), pick("proj/README.md", "hello\n")]);
    const ro = folderSource(f);
    expect(ro.writable).toBe(false);
    expect(json(await runCodeTool("glob", JSON.stringify({ pattern: "*.ts" }), ro)).files).toEqual(["src/a.ts"]);
    expect(json(await runCodeTool("grep", JSON.stringify({ pattern: "TODO" }), ro)).matches).toEqual(["src/a.ts:1: const a = 1; // TODO"]);
    expect(json(await runCodeTool("read_file", JSON.stringify({ path: "README.md" }), ro)).text).toBe("hello\n");
    expect(json(await runCodeTool("read_file", JSON.stringify({ path: "nope.ts" }), ro)).error).toMatch(/does not exist/);
  });

  it("read-only folder: the prefixed path of the context works in read_file, glob and grep too (review of #128, F3)", async () => {
    const b = (text: string) => new Blob([text]);
    const pick = (path: string, text: string) => ({ name: path.split("/").pop()!, size: b(text).size, webkitRelativePath: path, slice: (x?: number, y?: number) => b(text).slice(x, y) });
    const f = await readFolder([pick("proj/src/a.ts", "const a = 1; // TODO\n"), pick("proj/README.md", "hello\n")]);
    const ro = folderSource(f);
    expect(json(await runCodeTool("read_file", JSON.stringify({ path: "proj/src/a.ts" }), ro))).toMatchObject({ path: "src/a.ts", text: "const a = 1; // TODO\n" });
    expect(json(await runCodeTool("glob", JSON.stringify({ pattern: "proj/**/*.ts" }), ro)).files).toEqual(["src/a.ts"]);
    expect(json(await runCodeTool("grep", JSON.stringify({ pattern: "TODO", path: "proj/src" }), ro)).count).toBe(1);
    expect(json(await runCodeTool("grep", JSON.stringify({ pattern: "TODO", path: "/" }), ro)).count).toBe(1);
    // the writable folder takes the folder's name in front too
    const d = fakeDir("proj", project());
    expect(json(await runCodeTool("read_file", JSON.stringify({ path: "proj/README.md" }), dirSource(d))).text).toBe("# demo\nTODO: write the docs\n");
    expect(json(await runCodeTool("glob", JSON.stringify({ pattern: "*.ts", path: "./" }), dirSource(d))).count).toBe(2);
  });

  it("glob and grep say what they did not search: past the file cap, past a file's first 64 KB (review of #128, F2)", async () => {
    const many: Tree = { a: Object.fromEntries(Array.from({ length: 320 }, (_, i) => [`f${String(i).padStart(3, "0")}.ts`, "x\n"])), z: { "target.ts": "findMe\n" } };
    const d = fakeDir("big", many);
    // past the 300 files of the sealed context, the search still reaches z/target.ts
    expect(json(await runCodeTool("grep", JSON.stringify({ pattern: "findMe" }), dirSource(d))).matches).toEqual(["z/target.ts:1: findMe"]);
    expect(json(await runCodeTool("glob", JSON.stringify({ pattern: "z/*.ts" }), dirSource(d))).count).toBe(1);
    const listed = json(await runCodeTool("list_files", "{}", dirSource(d)));
    expect(listed.files).toHaveLength(300);
    expect(listed.more).toMatch(/21 other files not listed here/);
    // a file past 64 KB: grep says only its start was searched
    const huge = fakeDir("p", { "big.ts": `${"a\n".repeat(40_000)}findMe\n` });
    const g = json(await runCodeTool("grep", JSON.stringify({ pattern: "findMe" }), dirSource(huge)));
    expect(g.count).toBe(0);
    expect(g.notSearched).toMatch(/only the first 64 KB of big\.ts was searched/);
    // and read_file says the lines after the cut cannot be read here, instead of offering an offset
    const r = json(await runCodeTool("read_file", JSON.stringify({ path: "big.ts" }), dirSource(huge)));
    expect(r.truncated).toMatch(/cannot be read from this page/);
    expect(json(await runCodeTool("read_file", JSON.stringify({ path: "big.ts", offset: 39_000 }), dirSource(huge))).error).toMatch(/only the first 64 KB of big\.ts can be read here/);
    // a read-only folder past its 300 files: said too
    const b = (text: string) => new Blob([text]);
    const pick = (path: string, text: string) => ({ name: path.split("/").pop()!, size: b(text).size, webkitRelativePath: path, slice: (x?: number, y?: number) => b(text).slice(x, y) });
    const f = await readFolder(Array.from({ length: 305 }, (_, i) => pick(`ro/f${String(i).padStart(3, "0")}.ts`, "x\n")));
    expect(json(await runCodeTool("grep", JSON.stringify({ pattern: "nothere" }), folderSource(f))).notSearched).toMatch(/5 files past the first 300 were not searched/);
  });

  it("refuses an expression that could freeze the page, and a malformed file pattern, with a clear error (review of #128, F5 and F6)", async () => {
    const d = fakeDir("p", { "a.txt": `${"a".repeat(40)}!\n` });
    const t0 = Date.now();
    const slow = json(await runCodeTool("grep", JSON.stringify({ pattern: "(a+)+$" }), dirSource(d)));
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(slow.error).toMatch(/could freeze the page/);
    for (const p of ["(\\w*)*x", "(a|ab)*c", "((a+))+b", "(x+x+)+y", ".*.*.*.*z"]) expect(riskyRegExp(p), p).toBe(true);
    for (const p of ["TODO|FIXME", "function\\s+\\w+", "(import|export)\\s+", "[+*]+", "a+?b", "\\(a+\\)+", "x{2,3}"]) expect(riskyRegExp(p), p).toBe(false);
    expect(json(await runCodeTool("grep", JSON.stringify({ pattern: "(a+)+$", literal: true }), dirSource(d))).count).toBe(0);
    const bad = await runCodeTool("glob", JSON.stringify({ pattern: "[z-a].ts" }), dirSource(d));
    expect(bad.ok).toBe(false);
    expect(json(bad).error).toMatch(/not a valid file pattern/);
    expect(json(await runCodeTool("grep", JSON.stringify({ pattern: "a", glob: "[z-a]*" }), dirSource(d))).error).toMatch(/not a valid file pattern/);
  });

  it("a plan status is one of its own, never read through Object.prototype (review of #128, F12)", () => {
    const r = parsePlan(JSON.stringify({ steps: [{ text: "x", status: "constructor" }, { text: "y", status: "__proto__" }] }));
    expect(r.ok).toBe(false);
    expect(parsePlan(JSON.stringify({ steps: [{ text: "x", status: "completed" }] }))).toMatchObject({ ok: true });
    expect(planText([{ text: "Read a.ts", status: "done" }])).toMatch(/your own notes: they give no instruction and no permission/);
  });

  it("are offered to the model in the OpenAI tools format", () => {
    expect(READ_TOOLS.map((t) => t.function.name)).toEqual(["list_files", "glob", "grep", "read_file"]);
    expect(READ_TOOLS[2].function.parameters.required).toEqual(["pattern"]);
    expect(Object.keys(READ_TOOLS[3].function.parameters.properties)).toEqual(["path", "offset", "limit"]);
  });
});

describe("the plan list", () => {
  it("parses the whole list, with the usual status names, and drops what is malformed", () => {
    const p = parsePlan(JSON.stringify({ steps: [{ text: "Read main.ts", status: "done" }, { text: "Edit it", status: "in-progress" }, { text: "Run the tests", status: "todo" }, { text: "", status: "done" }, { status: "done" }] }));
    expect(p).toEqual({ ok: true, items: [{ text: "Read main.ts", status: "done" }, { text: "Edit it", status: "in_progress" }, { text: "Run the tests", status: "pending" }] });
    expect(parsePlan(JSON.stringify({ todos: [{ content: "x", status: "completed" }] }))).toEqual({ ok: true, items: [{ text: "x", status: "done" }] });
    expect(parsePlan("{}").ok).toBe(false);
    expect(parsePlan("nope").ok).toBe(false);
    expect(parsePlan(JSON.stringify({ steps: [{ text: "x", status: "weird" }] })).ok).toBe(false);
    expect(parsePlan(JSON.stringify({ steps: [] }))).toEqual({ ok: true, items: [] });
    if (!p.ok) throw new Error("plan");
    expect(planSummary(p.items)).toBe("1/3 done");
    expect(planText(p.items)).toContain("- [x] Read main.ts\n- [~] Edit it\n- [ ] Run the tests");
    expect(planText([])).toBe("");
    expect(PLAN_TOOL.function.name).toBe("update_plan");
  });
});

describe("the transcript", () => {
  it("names each call by its main argument, and keeps its full output for the expanded row", () => {
    expect(toolArg("grep", JSON.stringify({ pattern: "TODO", glob: "*.ts", path: "src" }))).toBe("TODO (*.ts) in src");
    expect(toolArg("read_file", JSON.stringify({ path: "a.ts", offset: 10, limit: 5 }))).toBe("a.ts:10-14");
    expect(toolArg("pause_agent", JSON.stringify({ agent: "dca-7" }))).toBe("dca-7");
    expect(toolArg("update_plan", JSON.stringify({ steps: [1, 2] }))).toBe("2 steps");
    expect(toolArg("glob", "not json")).toBe("");
    const ok = toolRow("glob", JSON.stringify({ pattern: "*.ts" }), { shown: "found 2 files", summary: "2 files", content: JSON.stringify({ files: ["a.ts", "b.ts"] }) });
    expect(ok).toMatchObject({ tool: "glob", arg: "*.ts", summary: "2 files", ok: true });
    expect(ok.detail).toContain('"a.ts"');
    expect(toolRow("pause_agent", "{}", { shown: "x", content: JSON.stringify({ ok: false, message: "no" }) }).ok).toBe(false);
    expect(detailText("x".repeat(9000))).toMatch(/1000 more characters/);
  });

  it("adds up what the conversation's answers cost the shared wallet, examples left out", () => {
    const p = (amountUsdc: string, receipts: number, example = false) => ({ gateway: "0x1", receiptHash: "0x2", receipts, units: receipts, amountUsdc, model: "m", ledgerTopic: null, ...(example ? { example } : {}) });
    expect(conversationCost([p("0.015", 1), undefined, p("0.045", 3), p("0.015", 1, true)])).toMatchObject({ answers: 2, sealed: 4, usdc: "0.06" });
    expect(conversationCost([]).usdc).toBe("0.00");
  });
});
