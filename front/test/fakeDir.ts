// Une fausse poignée de dossier en mémoire, à la forme de `FileSystemDirectoryHandle` (ce que src/ai/workspace.ts en
// utilise) : des fichiers texte ou binaires, des sous-dossiers, l'écriture, la suppression, un refus d'écrire au choix.
import type { WsDir, WsFile } from "@/ai/workspace";

export type Tree = { [name: string]: string | Uint8Array | Tree };

export function fakeDir(name: string, tree: Tree, opts: { readOnly?: boolean } = {}): WsDir & { tree: Tree } {
  const notFound = (n: string) => Object.assign(new Error(`${n} not found`), { name: "NotFoundError" });
  const file = (parent: Tree, n: string): WsFile => ({
    kind: "file",
    name: n,
    async getFile() {
      const v = parent[n];
      if (v === undefined || (typeof v !== "string" && !(v instanceof Uint8Array))) throw notFound(n);
      const blob = new Blob([typeof v === "string" ? v : (v as Uint8Array<ArrayBuffer>)]);
      return { name: n, size: blob.size, slice: (a?: number, z?: number) => blob.slice(a, z) };
    },
    async createWritable() {
      if (opts.readOnly) throw Object.assign(new Error("not allowed"), { name: "NotAllowedError" });
      let data = "";
      return { write: async (d: string) => { data += d; }, close: async () => { parent[n] = data; } };
    },
  });
  const dir = (t: Tree, n: string): WsDir => ({
    kind: "directory",
    name: n,
    async *values() {
      for (const [k, v] of Object.entries(t)) yield typeof v === "string" || v instanceof Uint8Array ? file(t, k) : dir(v, k);
    },
    async getDirectoryHandle(k, o) {
      const v = t[k];
      if (v === undefined) {
        if (!o?.create) throw notFound(k);
        t[k] = {};
      } else if (typeof v === "string" || v instanceof Uint8Array) throw Object.assign(new Error("type mismatch"), { name: "TypeMismatchError" });
      return dir(t[k] as Tree, k);
    },
    async getFileHandle(k, o) {
      const v = t[k];
      if (v === undefined) {
        if (!o?.create) throw notFound(k);
        t[k] = "";
      } else if (typeof v !== "string" && !(v instanceof Uint8Array)) throw Object.assign(new Error("type mismatch"), { name: "TypeMismatchError" });
      return file(t, k);
    },
    async removeEntry(k) {
      if (!(k in t)) throw notFound(k);
      delete t[k];
    },
  });
  return Object.assign(dir(tree, name), { tree });
}
