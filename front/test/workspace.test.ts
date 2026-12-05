// Le dossier en écriture, sur une fausse poignée en mémoire : lister, lire, écrire, remplacer, défaire, et chaque refus
// (.., chemin absolu, dossier ignoré, secret, binaire, trop grand, passage absent ou en double), le diff des cartes, le
// repli en lecture seule, le contexte de chaque question.
import { describe, expect, it } from "vitest";
import { READ_ONLY_NOTE, WRITE_MAX_BYTES, applyEdit, canWriteFolder, checkPath, lineDiff, listTree, pickWritableFolder, readAt, snapshotWorkspace, writeAt } from "@/ai/workspace";
import { folderContext } from "@/ai/folder";
import { fakeDir } from "./fakeDir";

const project = () => fakeDir("proj", {
  "README.md": "# proj\nA small project.\n",
  src: { "main.ts": "export const main = () => 42;\n", "util.ts": "export const one = 1;\nexport const two = 2;\n" },
  node_modules: { lib: { "index.js": "module.exports = 1;" } },
  ".git": { HEAD: "ref: refs/heads/main" },
  ".env": "KEY=secret",
  "logo.png": new Uint8Array([137, 80, 78, 71, 0, 0]),
  "data.txt": new Uint8Array([104, 105, 0, 1, 2]),
  "big.md": "x".repeat(20 * 1024),
  "pnpm-lock.yaml": "lockfileVersion: 9",
});

describe("paths", () => {
  it("keeps a clean relative path", () => {
    expect(checkPath("./src//main.ts")).toEqual({ ok: true, path: "src/main.ts", parts: ["src", "main.ts"] });
    expect(checkPath("src\\util.ts")).toMatchObject({ ok: true, path: "src/util.ts" });
  });
  it("refuses .., absolute paths, ignored folders, secrets, binaries and lockfiles", () => {
    for (const p of ["../x.ts", "src/../../x", "/etc/passwd", "C:/x.ts", "~/x", "file:///x", "", "node_modules/a.js", ".git/HEAD", "src/.cache/x.ts", ".env", "id_rsa", "logo.png", "pnpm-lock.yaml"]) {
      expect(checkPath(p).ok, p).toBe(false);
    }
    expect(checkPath(42).ok).toBe(false);
  });
});

describe("reading the folder", () => {
  it("lists the tree without entering ignored folders, with the same filters as the read-only folder", async () => {
    const t = await listTree(project());
    expect(t.files.map((f) => f.path)).toEqual(["big.md", "data.txt", "README.md", "src/main.ts", "src/util.ts"]);
    expect(t.skipped).toMatchObject({ folder: 2, secret: 1, binary: 1, lockfile: 1 });
  });
  it("reads a text file, refuses a binary one, a missing one and a path outside", async () => {
    const d = project();
    expect(await readAt(d, "src/main.ts")).toMatchObject({ ok: true, path: "src/main.ts", text: "export const main = () => 42;\n", truncated: false });
    expect(await readAt(d, "data.txt")).toMatchObject({ ok: false, error: expect.stringContaining("not a text file") });
    expect(await readAt(d, "src/nope.ts")).toMatchObject({ ok: false, error: "src/nope.ts does not exist" });
    expect(await readAt(d, "../secret")).toMatchObject({ ok: false, error: expect.stringContaining("..") });
  });
  it("sends the whole tree and the small files with each question; the model reads the rest", async () => {
    const f = await snapshotWorkspace(project());
    expect(f.writable).toBe(true);
    expect(f.name).toBe("proj");
    expect(f.files.map((x) => x.path)).toEqual(["README.md", "src/main.ts", "src/util.ts"]);
    const ctx = folderContext(f);
    expect(ctx).toContain("big.md (20 KB)");
    expect(ctx).toContain("read them with read_file");
    expect(ctx).toContain("=== src/main.ts");
    expect(ctx).not.toContain("KEY=secret");
    expect(ctx).not.toContain("xxxxxxxx");
  });
});

describe("writing", () => {
  it("writes a file, creating its folders", async () => {
    const d = project();
    expect(await writeAt(d, "src/new/deep.ts", "export {};\n")).toEqual({ ok: true });
    expect(((d.tree.src as Record<string, unknown>).new as Record<string, unknown>)["deep.ts"]).toBe("export {};\n");
  });
  it("refuses a write over 256 KB, a non-text content and a refused path", async () => {
    const d = project();
    expect(await writeAt(d, "a.txt", "x".repeat(WRITE_MAX_BYTES + 1))).toMatchObject({ ok: false, error: expect.stringContaining("256 KB") });
    expect(await writeAt(d, "a.txt", "a\u0000b")).toMatchObject({ ok: false, error: "the content is not text" });
    expect(await writeAt(d, ".env", "X=1")).toMatchObject({ ok: false });
    expect(await writeAt(d, "node_modules/x.js", "1")).toMatchObject({ ok: false });
    expect(d.tree[".env"]).toBe("KEY=secret");
  });
  it("says when the browser refuses to write", async () => {
    const d = fakeDir("p", { "a.ts": "1" }, { readOnly: true });
    expect(await writeAt(d, "a.ts", "2")).toMatchObject({ ok: false, error: expect.stringContaining("did not allow") });
  });
  it("replaces an exact passage found once, and refuses one found twice or not at all", () => {
    expect(applyEdit("a\nb\nc\n", "b\n", "B\n")).toEqual({ ok: true, text: "a\nB\nc\n" });
    expect(applyEdit("x x", "x", "y")).toMatchObject({ ok: false, error: expect.stringContaining("more than once") });
    expect(applyEdit("abc", "z", "y")).toMatchObject({ ok: false, error: expect.stringContaining("not found") });
    expect(applyEdit("abc", "", "y")).toMatchObject({ ok: false });
  });
});

describe("the diff on a change card", () => {
  it("shows the changed lines with two lines around, and counts them", () => {
    const before = Array.from({ length: 20 }, (_, k) => `line ${k}`).join("\n") + "\n";
    const after = before.replace("line 10\n", "line ten\n");
    const d = lineDiff(before, after);
    expect(d.added).toBe(1);
    expect(d.removed).toBe(1);
    expect(d.lines).toEqual([
      { t: "…", text: "" }, { t: " ", text: "line 8" }, { t: " ", text: "line 9" }, { t: "-", text: "line 10" }, { t: "+", text: "line ten" }, { t: " ", text: "line 11" }, { t: " ", text: "line 12" }, { t: "…", text: "" },
    ]);
  });
  it("a new file is all additions, cut to the lines shown", () => {
    const d = lineDiff(null, Array.from({ length: 100 }, (_, k) => `${k}`).join("\n"));
    expect(d.added).toBe(100);
    expect(d.lines).toHaveLength(60);
    expect(d.more).toBe(40);
  });
});

describe("where the browser cannot write", () => {
  it("keeps the folder read-only and says why", async () => {
    expect(canWriteFolder({})).toBe(false);
    expect(canWriteFolder({ showDirectoryPicker: () => null, isSecureContext: false })).toBe(false);
    expect(canWriteFolder({ showDirectoryPicker: () => null, isSecureContext: true })).toBe(true);
    expect(await pickWritableFolder({})).toBeNull();
    expect(READ_ONLY_NOTE).toBe("Writing in the folder needs Chrome or Edge; here Sealy reads it only.");
  });
  it("asks for readwrite access, and a cancel is not an error", async () => {
    const modes: unknown[] = [];
    const d = fakeDir("p", {});
    expect(await pickWritableFolder({ isSecureContext: true, showDirectoryPicker: async (o: unknown) => { modes.push(o); return d; } })).toBe(d);
    expect(modes).toEqual([{ mode: "readwrite" }]);
    expect(await pickWritableFolder({ isSecureContext: true, showDirectoryPicker: async () => { throw Object.assign(new Error("cancel"), { name: "AbortError" }); } })).toBeNull();
  });
});
