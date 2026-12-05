// Les outils de fichiers du modèle (format `tools` d'OpenAI), exécutés dans le navigateur sur la poignée du dossier en
// écriture (src/ai/workspace.ts) : lister, lire, et proposer une écriture ou un remplacement. Une proposition ne touche
// jamais le disque : elle devient une carte dans le chat, et c'est le clic « Apply » du visiteur qui écrit. Le résultat
// renvoyé au modèle dit ce que le visiteur a choisi. Tests : test/fileTools.test.ts.
import { applyEdit, checkContent, checkPath, currentText, lineDiff, listTree, readAt, removeAt, writeAt, type Diff, type WsDir } from "@/ai/workspace";
import { SKIP_LABEL, sizeText, type SkipReason } from "@/ai/folder";
import type { ToolSpec } from "@/ai/tools";

export const FILE_TOOL_NAMES = ["list_files", "read_file", "write_file", "edit_file"] as const;
export type FileToolName = (typeof FILE_TOOL_NAMES)[number];
export const isFileTool = (n: string): n is FileToolName => (FILE_TOOL_NAMES as readonly string[]).includes(n);

const str = (description: string) => ({ type: "string", description });
export const FILE_TOOLS: ToolSpec[] = [
  { type: "function", function: { name: "list_files", description: "List the text files of the visitor's working folder (paths relative to the folder, with sizes). Ignored folders, binaries, lockfiles and secrets are left out.", parameters: { type: "object", properties: {}, additionalProperties: false } } },
  { type: "function", function: { name: "read_file", description: "Read one text file of the working folder (64 KB at most).", parameters: { type: "object", properties: { path: str("The path relative to the folder, for example src/main.ts.") }, required: ["path"], additionalProperties: false } } },
  { type: "function", function: { name: "write_file", description: "Propose to write a whole file (create it or replace all its content). The visitor sees the change and applies or skips it; the result says which. 256 KB at most.", parameters: { type: "object", properties: { path: str("The path relative to the folder."), content: str("The whole new content of the file.") }, required: ["path", "content"], additionalProperties: false } } },
  { type: "function", function: { name: "edit_file", description: "Propose to replace an exact passage of a file: old_string must occur exactly once in the file. The visitor sees the change and applies or skips it; the result says which.", parameters: { type: "object", properties: { path: str("The path relative to the folder."), old_string: str("The exact text to replace, copied from the file, with enough lines around it to be unique."), new_string: str("The text that replaces it.") }, required: ["path", "old_string", "new_string"], additionalProperties: false } } },
];

/** Une modification proposée par le modèle, montrée au visiteur avant toute écriture. */
export type Proposal = {
  /** L'identifiant de l'appel d'outil du modèle. */
  id: string;
  kind: "write" | "edit";
  path: string;
  /** Le contenu au moment de la proposition ; null : un nouveau fichier. */
  before: string | null;
  after: string;
  diff: Diff;
  /** Pour un remplacement : refait sur le contenu du disque au moment du clic. */
  edit?: { oldString: string; newString: string };
};

/** Ce que le visiteur a choisi pour une proposition. */
export type Decision = { choice: "applied" } | { choice: "skipped" } | { choice: "failed"; error: string };

/** Ce que la page fournit aux outils de fichiers. */
export type FileHost = {
  root: WsDir;
  /** Montre les propositions d'une réponse et rend, dans le même ordre, ce que le visiteur a choisi pour chacune. */
  decide(proposals: Proposal[]): Promise<Decision[]>;
};

const FILE_HEAD_KB = 64;
export type FileToolResult = { content: string; shown: string };
const out = (v: unknown) => JSON.stringify(v);
const parseArgs = (raw: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(raw) as unknown;
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** `list_files` et `read_file` : rendus tout de suite. */
export async function runReadTool(name: "list_files" | "read_file", rawArgs: string, root: WsDir): Promise<FileToolResult> {
  if (name === "list_files") {
    const t = await listTree(root);
    const left = Object.entries(t.skipped).map(([r, n]) => `${n} ${SKIP_LABEL[r as SkipReason]}`);
    return { shown: `listed the ${t.files.length} text files of the folder`, content: out({ files: t.files.map((f) => `${f.path} (${sizeText(f.size)})`), leftOut: left, ...(t.cut ? { note: "the listing stopped early: the folder is very large" } : {}) }) };
  }
  const args = parseArgs(rawArgs);
  const r = await readAt(root, args.path);
  if (!r.ok) return { shown: `could not read ${String(args.path ?? "").slice(0, 80)}`, content: out({ error: r.error }) };
  return { shown: `read ${r.path}`, content: out({ path: r.path, size: r.size, ...(r.truncated ? { truncated: `only the first ${FILE_HEAD_KB} KB` } : {}), text: r.text }) };
}

/**
 * `write_file` et `edit_file` : prépare la proposition (rien n'est écrit), ou rend l'erreur pour le modèle.
 * `overlay` : les contenus déjà proposés dans cette réponse, pour qu'un second remplacement du même fichier s'y applique.
 */
export async function prepareProposal(name: "write_file" | "edit_file", id: string, rawArgs: string, root: WsDir, overlay: Map<string, string | null>): Promise<{ ok: true; proposal: Proposal } | { ok: false; result: FileToolResult }> {
  const args = parseArgs(rawArgs);
  const fail = (error: string) => ({ ok: false as const, result: { shown: `could not propose a change to ${String(args.path ?? "").slice(0, 80) || "a file"}`, content: out({ applied: false, error }) } });
  const c = checkPath(args.path);
  if (!c.ok) return fail(c.error);
  let before: string | null;
  if (overlay.has(c.path)) before = overlay.get(c.path) ?? null;
  else {
    const cur = await currentText(root, c.path);
    if (!cur.ok) return fail(cur.error);
    before = cur.text;
  }
  let after: string;
  let edit: Proposal["edit"];
  if (name === "write_file") {
    const body = checkContent(args.content);
    if (!body.ok) return fail(body.error);
    after = body.text;
  } else {
    if (before === null) return fail(`${c.path} does not exist: use write_file to create it`);
    const e = applyEdit(before, args.old_string, args.new_string);
    if (!e.ok) return fail(e.error);
    const body = checkContent(e.text);
    if (!body.ok) return fail(body.error);
    after = e.text;
    edit = { oldString: args.old_string as string, newString: args.new_string as string };
  }
  if (after === before) return fail("the change leaves the file as it is");
  overlay.set(c.path, after);
  return { ok: true, proposal: { id, kind: name === "write_file" ? "write" : "edit", path: c.path, before, after, diff: lineDiff(before, after), ...(edit ? { edit } : {}) } };
}

/** Ce que l'on garde d'une modification appliquée pour la défaire : le contenu d'avant (null : le fichier n'existait pas) et celui écrit. */
export type Applied = { path: string; previous: string | null; written: string };

/** Applique une proposition sur le disque (le clic « Apply ») ; un remplacement est refait sur le contenu actuel. */
export async function applyProposal(root: WsDir, p: Proposal): Promise<{ ok: true; applied: Applied } | { ok: false; error: string }> {
  const cur = await currentText(root, p.path);
  if (!cur.ok) return cur;
  let text = p.after;
  if (p.edit) {
    if (cur.text === null) return { ok: false, error: `${p.path} no longer exists` };
    const e = applyEdit(cur.text, p.edit.oldString, p.edit.newString);
    if (!e.ok) return { ok: false, error: `the file changed since the proposal: ${e.error}` };
    text = e.text;
  }
  const w = await writeAt(root, p.path, text);
  if (!w.ok) return w;
  return { ok: true, applied: { path: p.path, previous: cur.text, written: text } };
}

/** Défait une modification appliquée, si le fichier n'a pas changé depuis. */
export async function undoApplied(root: WsDir, a: Applied): Promise<{ ok: true } | { ok: false; error: string }> {
  const cur = await currentText(root, a.path);
  if (!cur.ok) return cur;
  if (cur.text !== a.written) return { ok: false, error: `${a.path} changed since: not undone` };
  return a.previous === null ? removeAt(root, a.path) : writeAt(root, a.path, a.previous);
}

/** Le résultat d'une proposition pour le modèle, d'après le choix du visiteur. */
export function decisionResult(p: Proposal, d: Decision): FileToolResult {
  if (d.choice === "applied") return { shown: `${p.kind === "write" && p.before === null ? "created" : "changed"} ${p.path} (applied by you)`, content: out({ path: p.path, applied: true, message: "The visitor applied this change: the file on disk now has it." }) };
  if (d.choice === "skipped") return { shown: `did not change ${p.path} (skipped by you)`, content: out({ path: p.path, applied: false, message: "The visitor skipped this change: the file was not modified. Do not propose it again unless asked." }) };
  return { shown: `could not change ${p.path}`, content: out({ path: p.path, applied: false, error: d.error }) };
}
