// Les outils de fichiers du modèle (format `tools` d'OpenAI), exécutés dans le navigateur sur la poignée du dossier en
// écriture (src/ai/workspace.ts) : les lectures (src/ai/codeTools.ts : lister, glob, grep, lire une plage de lignes),
// et proposer une écriture ou un remplacement. Une proposition ne touche jamais le disque : elle devient une carte dans
// le chat, et c'est le clic « Apply » du visiteur qui écrit. Le résultat renvoyé au modèle dit ce que le visiteur a
// choisi. Tests : test/changes.test.ts, test/codeTools.test.ts.
import { applyEdit, checkContent, checkPath, currentText, lineDiff, removeAt, writeAt, type Diff, type WsDir } from "@/ai/workspace";
import { READ_TOOLS, READ_TOOL_NAMES, dirSource, runCodeTool } from "@/ai/codeTools";
import type { ToolSpec } from "@/ai/tools";

export const WRITE_TOOL_NAMES = ["write_file", "edit_file"] as const;
export const FILE_TOOL_NAMES = [...READ_TOOL_NAMES, ...WRITE_TOOL_NAMES] as const;
export type FileToolName = (typeof FILE_TOOL_NAMES)[number];
export const isFileTool = (n: string): n is FileToolName => (FILE_TOOL_NAMES as readonly string[]).includes(n);
export const isWriteTool = (n: string): n is (typeof WRITE_TOOL_NAMES)[number] => (WRITE_TOOL_NAMES as readonly string[]).includes(n);

const str = (description: string) => ({ type: "string", description });
export const WRITE_TOOLS: ToolSpec[] = [
  { type: "function", function: { name: "write_file", description: "Propose to write a whole file (create it or replace all its content). The visitor sees the change and applies or skips it; the result says which. 256 KB at most.", parameters: { type: "object", properties: { path: str("The path relative to the folder."), content: str("The whole new content of the file.") }, required: ["path", "content"], additionalProperties: false } } },
  { type: "function", function: { name: "edit_file", description: "Propose to replace an exact passage of a file: old_string must occur exactly once in the file. The visitor sees the change and applies or skips it; the result says which.", parameters: { type: "object", properties: { path: str("The path relative to the folder."), old_string: str("The exact text to replace, copied from the file, with enough lines around it to be unique."), new_string: str("The text that replaces it.") }, required: ["path", "old_string", "new_string"], additionalProperties: false } } },
];
/** Les outils d'un dossier en écriture : les lectures, puis les écritures. */
export const FILE_TOOLS: ToolSpec[] = [...READ_TOOLS, ...WRITE_TOOLS];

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

export type FileToolResult = { content: string; shown: string; summary?: string };
const out = (v: unknown) => JSON.stringify(v);
const parseArgs = (raw: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(raw) as unknown;
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** Les lectures (`list_files`, `glob`, `grep`, `read_file`) sur la poignée du dossier : rendues tout de suite. */
export async function runReadTool(name: (typeof READ_TOOL_NAMES)[number], rawArgs: string, root: WsDir): Promise<FileToolResult> {
  return runCodeTool(name, rawArgs, dirSource(root));
}

/**
 * `write_file` et `edit_file` : prépare la proposition (rien n'est écrit), ou rend l'erreur pour le modèle.
 * `overlay` : les contenus déjà proposés dans cette réponse, pour qu'un second remplacement du même fichier s'y applique.
 */
export async function prepareProposal(name: "write_file" | "edit_file", id: string, rawArgs: string, root: WsDir, overlay: Map<string, string | null>): Promise<{ ok: true; proposal: Proposal } | { ok: false; result: FileToolResult }> {
  const args = parseArgs(rawArgs);
  const fail = (error: string) => ({ ok: false as const, result: { shown: `could not propose a change to ${String(args.path ?? "").slice(0, 80) || "a file"}`, summary: error.length > 60 ? `${error.slice(0, 57)}…` : error, content: out({ applied: false, error }) } });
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
  const counts = `+${p.diff.added} −${p.diff.removed}`;
  if (d.choice === "applied") return { shown: `${p.kind === "write" && p.before === null ? "created" : "changed"} ${p.path} (applied by you)`, summary: `${counts}, applied`, content: out({ path: p.path, applied: true, message: "The visitor applied this change: the file on disk now has it." }) };
  if (d.choice === "skipped") return { shown: `did not change ${p.path} (skipped by you)`, summary: `${counts}, skipped by you`, content: out({ path: p.path, applied: false, message: "The visitor skipped this change: the file was not modified. Do not propose it again unless asked." }) };
  return { shown: `could not change ${p.path}`, summary: "not applied", content: out({ path: p.path, applied: false, error: d.error }) };
}
