// Le dossier de travail lu dans le navigateur : les dossiers ignorés, le reniflage des binaires, les limites par fichier
// et en tout, la coupure dite, les comptes par raison, le texte donné au modèle.
import { describe, expect, it } from "vitest";
import { FILES_MAX, FILE_MAX_BYTES, TOTAL_MAX_BYTES, cutUtf8, folderContext, folderMemo, looksBinary, readFolder, skipByPath, skippedCount, type PickedFile } from "@/ai/folder";

/** Un fichier choisi dans un dossier (comme `File` avec `webkitRelativePath`). */
function picked(path: string, content: string | Uint8Array, inFolder = true): PickedFile {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const blob = new Blob([bytes as Uint8Array<ArrayBuffer>]);
  return { name: path.split("/").pop() ?? path, size: bytes.length, webkitRelativePath: inFolder ? path : "", slice: (a, b) => blob.slice(a, b) };
}

describe("the folder filter", () => {
  it("skips ignored folders, dot-folders, lockfiles, secrets and binaries by their path", () => {
    expect(skipByPath("proj/node_modules/x/index.js")).toBe("folder");
    expect(skipByPath("proj/.git/config")).toBe("folder");
    expect(skipByPath("proj/src/.cache/a.txt")).toBe("folder");
    expect(skipByPath("proj/dist/app.js")).toBe("folder");
    for (const d of ["build", ".next", "vendor", "target"]) expect(skipByPath(`proj/${d}/f.txt`)).toBe("folder");
    expect(skipByPath("proj/pnpm-lock.yaml")).toBe("lockfile");
    expect(skipByPath("proj/package-lock.json")).toBe("lockfile");
    expect(skipByPath("proj/Cargo.lock")).toBe("lockfile");
    expect(skipByPath("proj/.env")).toBe("secret");
    expect(skipByPath("proj/.env.local")).toBe("secret");
    expect(skipByPath("proj/keys/server.pem")).toBe("secret");
    expect(skipByPath("proj/logo.png")).toBe("binary");
    expect(skipByPath("proj/src/main.ts")).toBeNull();
    expect(skipByPath("proj/README")).toBeNull();
    // the picked folder itself may have any name
    expect(skipByPath("node_modules/readme.md")).toBeNull();
    // a single picked file, no folder
    expect(skipByPath("notes.md")).toBeNull();
  });

  it("sniffs binaries by a NUL byte or invalid UTF-8, and lets a cut last character through", () => {
    expect(looksBinary(new Uint8Array([0x68, 0x00, 0x69]))).toBe(true);
    expect(looksBinary(new Uint8Array([0xff, 0xfe, 0x41]))).toBe(true);
    expect(looksBinary(new TextEncoder().encode("hello, wörld"))).toBe(false);
    const e = new TextEncoder().encode("café");
    expect(looksBinary(e.subarray(0, e.length - 1))).toBe(false);
  });

  it("cuts UTF-8 without breaking a character", () => {
    expect(cutUtf8("abc", 10)).toEqual({ text: "abc", bytes: 3, cut: false });
    const r = cutUtf8("aé", 2);
    expect(r).toEqual({ text: "a", bytes: 1, cut: true });
  });

  it("keeps text files in path order and counts what it left out, by reason", async () => {
    const f = await readFolder([
      picked("proj/src/b.ts", "export const b = 2;\n"),
      picked("proj/README.md", "# Proj\n"),
      picked("proj/node_modules/x/i.js", "x"),
      picked("proj/.git/HEAD", "ref"),
      picked("proj/pnpm-lock.yaml", "lock"),
      picked("proj/.env", "SECRET=1"),
      picked("proj/img.png", new Uint8Array([137, 80, 78, 71])),
      picked("proj/data.bin2", new Uint8Array([1, 0, 2, 3])),
      picked("proj/empty.txt", ""),
    ]);
    expect(f.name).toBe("proj");
    expect(f.files.map((x) => x.path)).toEqual(["proj/README.md", "proj/src/b.ts"]);
    expect(f.skipped).toEqual({ folder: 2, lockfile: 1, secret: 1, binary: 2, empty: 1 });
    expect(skippedCount(f)).toBe(7);
    expect(f.picked).toBe(9);
    expect(f.totalBytes).toBe("# Proj\n".length + "export const b = 2;\n".length);
  });

  it("cuts a file at 64 KB, says so, and stops the total at 256 KB", async () => {
    const big = "x".repeat(FILE_MAX_BYTES + 5000);
    const files = Array.from({ length: 6 }, (_, i) => picked(`p/f${i}.txt`, big));
    const f = await readFolder(files);
    expect(f.files.length).toBe(4);
    expect(f.files.every((x) => x.truncated && x.text.length === FILE_MAX_BYTES)).toBe(true);
    expect(f.totalBytes).toBe(TOTAL_MAX_BYTES);
    expect(f.skipped.total).toBe(2);
    expect(folderContext(f)).toContain("truncated to the first 64 KB");
  });

  it("lists 300 files at most", async () => {
    const files = Array.from({ length: FILES_MAX + 12 }, (_, i) => picked(`p/f${String(i).padStart(4, "0")}.txt`, "a"));
    const f = await readFolder(files);
    expect(f.files.length).toBe(FILES_MAX);
    expect(f.skipped["too-many"]).toBe(12);
  });

  it("names loose files \"picked files\", and keeps only names and paths in its memo", async () => {
    const f = await readFolder([picked("a.md", "A", false), picked("b.md", "B", false)]);
    expect(f.name).toBe("picked files");
    expect(f.loose).toBe(true);
    expect(folderMemo(f)).toEqual({ name: "picked files", paths: ["a.md", "b.md"] });
    expect(JSON.stringify(folderMemo(f))).not.toContain("\"A\"");
  });
});

describe("the folder's text for the model", () => {
  it("puts each file under its path, with the folder's counts first", async () => {
    const f = await readFolder([picked("proj/a.ts", "const a = 1;"), picked("proj/logo.png", new Uint8Array([1]))]);
    const t = folderContext(f);
    expect(t.startsWith('The visitor\'s working folder "proj" (the paths below are relative to it): 1 text file, 12 B of text, 1 other file left out (1 not text).')).toBe(true);
    // les chemins relatifs au dossier, ceux que glob, grep et read_file prennent (revue de #128, F3)
    expect(t).toContain("=== a.ts (12 B) ===\nconst a = 1;");
    expect(t).not.toContain("=== proj/a.ts");
  });
});
