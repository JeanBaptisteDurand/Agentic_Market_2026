// Les outils de fichiers du modèle et les cartes des modifications : une proposition ne touche jamais le disque avant
// « Apply » ; « Skip » ne l'écrit pas ; « Apply all in this answer » suit l'ordre ; « Undo » rend le contenu d'avant (ou
// retire un fichier créé) ; le résultat pour le modèle dit le choix du visiteur.
import { describe, expect, it } from "vitest";
import { FILE_TOOLS, decisionResult, prepareProposal, runReadTool } from "@/ai/fileTools";
import { createChangeBook } from "@/ai/changes";
import type { WsDir } from "@/ai/workspace";
import { fakeDir } from "./fakeDir";

const project = () => fakeDir("proj", { src: { "main.ts": "export const main = () => 42;\n" }, "README.md": "# proj\n", node_modules: { "x.js": "1" } });
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("the file tools", () => {
  it("are in the OpenAI tools format, with their arguments", () => {
    expect(FILE_TOOLS.map((t) => t.function.name)).toEqual(["list_files", "glob", "grep", "read_file", "write_file", "edit_file"]);
    expect(FILE_TOOLS[5].function.parameters.required).toEqual(["path", "old_string", "new_string"]);
  });
  it("list and read at once", async () => {
    const d = project();
    const l = await runReadTool("list_files", "{}", d);
    expect(JSON.parse(l.content).files).toEqual(["README.md (7 B)", "src/main.ts (30 B)"]);
    const r = await runReadTool("read_file", JSON.stringify({ path: "src/main.ts" }), d);
    expect(r.shown).toBe("read src/main.ts");
    expect(JSON.parse(r.content).text).toContain("42");
    expect(JSON.parse((await runReadTool("read_file", JSON.stringify({ path: "node_modules/x.js" }), d)).content).error).toContain("ignored folder");
    expect(JSON.parse((await runReadTool("read_file", "not json", d)).content).error).toBeTruthy();
  });
  it("prepare a change without writing anything, and refuse what cannot apply", async () => {
    const d = project();
    const overlay = new Map<string, string | null>();
    const e = await prepareProposal("edit_file", "c1", JSON.stringify({ path: "src/main.ts", old_string: "42", new_string: "43" }), d, overlay);
    expect(e.ok && e.proposal).toMatchObject({ kind: "edit", path: "src/main.ts", after: "export const main = () => 43;\n", diff: { added: 1, removed: 1 } });
    expect((d.tree.src as Record<string, string>)["main.ts"]).toContain("42");
    // a second edit of the same file in the same answer applies over the first
    const e2 = await prepareProposal("edit_file", "c2", JSON.stringify({ path: "src/main.ts", old_string: "43", new_string: "44" }), d, overlay);
    expect(e2.ok && e2.proposal.before).toBe("export const main = () => 43;\n");
    const w = await prepareProposal("write_file", "c3", JSON.stringify({ path: "docs/new.md", content: "hi\n" }), d, overlay);
    expect(w.ok && w.proposal).toMatchObject({ kind: "write", before: null, diff: { added: 1, removed: 0 } });
    for (const args of [
      { path: "src/main.ts", old_string: "nope", new_string: "x" },
      { path: "../x", old_string: "a", new_string: "b" },
      { path: "src/none.ts", old_string: "a", new_string: "b" },
    ]) expect((await prepareProposal("edit_file", "x", JSON.stringify(args), d, new Map())).ok).toBe(false);
    expect((await prepareProposal("write_file", "x", JSON.stringify({ path: "a.txt", content: "x".repeat(256 * 1024 + 1) }), d, new Map())).ok).toBe(false);
    expect((await prepareProposal("write_file", "x", JSON.stringify({ path: "README.md", content: "# proj\n" }), d, new Map())).ok).toBe(false);
  });
});

async function proposed(d: WsDir & { tree: Record<string, unknown> }, calls: Array<["write_file" | "edit_file", Record<string, string>]>) {
  let root: WsDir | null = d;
  const book = createChangeBook({ root: () => root });
  const overlay = new Map<string, string | null>();
  const ps = [];
  for (const [k, [name, args]] of calls.entries()) {
    const r = await prepareProposal(name, `c${k}`, JSON.stringify(args), d, overlay);
    if (!r.ok) throw new Error(r.result.content);
    ps.push(r.proposal);
  }
  const { batch, decided } = book.propose(ps);
  return { book, batch, decided, ps, drop: () => { root = null; } };
}

describe("the change cards", () => {
  it("Apply writes, Skip does not, and the model learns each choice", async () => {
    const d = project();
    const { book, batch, decided, ps } = await proposed(d, [["edit_file", { path: "src/main.ts", old_string: "42", new_string: "43" }], ["write_file", { path: "notes.md", content: "n\n" }]]);
    const [a, b] = book.list(batch);
    expect(a.state).toBe("pending");
    await book.apply(a.key);
    expect((d.tree.src as Record<string, string>)["main.ts"]).toContain("43");
    book.skip(b.key);
    expect(d.tree["notes.md"]).toBeUndefined();
    const out = await decided;
    expect(out).toEqual([{ choice: "applied" }, { choice: "skipped" }]);
    expect(JSON.parse(decisionResult(ps[0], out[0]).content)).toMatchObject({ applied: true });
    expect(JSON.parse(decisionResult(ps[1], out[1]).content)).toMatchObject({ applied: false, message: expect.stringContaining("skipped") });
  });
  it("Apply all in this answer applies in order, a second edit on top of the first", async () => {
    const d = project();
    const { book, batch, decided } = await proposed(d, [["edit_file", { path: "src/main.ts", old_string: "42", new_string: "43" }], ["edit_file", { path: "src/main.ts", old_string: "43", new_string: "44" }]]);
    await book.applyAll(batch);
    expect(await decided).toEqual([{ choice: "applied" }, { choice: "applied" }]);
    expect((d.tree.src as Record<string, string>)["main.ts"]).toBe("export const main = () => 44;\n");
  });
  it("Undo restores the previous content, or removes a created file, while the page is open", async () => {
    const d = project();
    const { book, batch } = await proposed(d, [["edit_file", { path: "src/main.ts", old_string: "42", new_string: "43" }], ["write_file", { path: "new/file.md", content: "x\n" }]]);
    await book.applyAll(batch);
    const [a, b] = book.list(batch);
    await book.undo(a.key);
    await book.undo(b.key);
    expect((d.tree.src as Record<string, string>)["main.ts"]).toContain("42");
    expect((d.tree.new as Record<string, string>)["file.md"]).toBeUndefined();
    expect(book.list(batch).map((c) => c.state)).toEqual(["undone", "undone"]);
  });
  it("does not undo over a file changed since, and keeps it applied", async () => {
    const d = project();
    const { book, batch } = await proposed(d, [["edit_file", { path: "src/main.ts", old_string: "42", new_string: "43" }]]);
    const [a] = book.list(batch);
    await book.apply(a.key);
    (d.tree.src as Record<string, string>)["main.ts"] = "changed by hand\n";
    await book.undo(a.key);
    expect(book.get(a.key)).toMatchObject({ state: "applied", error: expect.stringContaining("changed since") });
    expect((d.tree.src as Record<string, string>)["main.ts"]).toBe("changed by hand\n");
  });
  it("says when the file changed before Apply, and when the folder was removed", async () => {
    const d = project();
    const { book, batch, decided, drop } = await proposed(d, [["edit_file", { path: "src/main.ts", old_string: "42", new_string: "43" }], ["write_file", { path: "a.md", content: "a" }]]);
    const [a, b] = book.list(batch);
    (d.tree.src as Record<string, string>)["main.ts"] = "no number here\n";
    await book.apply(a.key);
    expect(book.get(a.key)).toMatchObject({ state: "failed", error: expect.stringContaining("changed since the proposal") });
    drop();
    await book.apply(b.key);
    const out = await decided;
    expect(out[1]).toMatchObject({ choice: "failed", error: expect.stringContaining("removed") });
    expect(d.tree["a.md"]).toBeUndefined();
  });
  it("skips what still waits when the folder goes away", async () => {
    const d = project();
    const { book, decided } = await proposed(d, [["write_file", { path: "a.md", content: "a" }]]);
    let done = false;
    void decided.then(() => { done = true; });
    await tick();
    expect(done).toBe(false);
    book.cancelPending();
    expect(await decided).toEqual([{ choice: "skipped" }]);
  });
});
