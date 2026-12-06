// Le dossier de travail en écriture (JB, 5/12 : « l'IA doit pouvoir modifier et écrire dans le dossier, comme notre
// propre Claude Code, mais en ligne »). Le navigateur donne une poignée de dossier (`showDirectoryPicker`, mode
// « readwrite », Chrome et Edge) ; elle reste en mémoire le temps de la page, jamais gardée ni envoyée. Ici, les
// opérations sur cette poignée : lister, lire, écrire, remplacer un passage, défaire, et le petit diff montré au
// visiteur avant toute écriture. Les mêmes filtres que la lecture du dossier (src/ai/folder.ts). Tests :
// test/workspace.test.ts (sur une fausse poignée en mémoire).
import { FILES_MAX, FILE_MAX_BYTES, IGNORED_FOLDERS, cutUtf8, looksBinary, readFolder, skipByPath, type Folder, type PickedFile, type SkipReason } from "@/ai/folder";

/** Une écriture de plus de 256 Ko est refusée. */
export const WRITE_MAX_BYTES = 256 * 1024;
/** Au plus tant d'entrées visitées en listant (un dossier immense s'arrête là, et c'est dit). */
export const WALK_MAX = 5000;
/** Les fichiers montrés en entier dans le contexte de chaque question : 16 Ko au plus chacun (le reste se lit avec read_file). */
export const SMALL_FILE_BYTES = 16 * 1024;

/** Ce que la page utilise d'un `FileSystemFileHandle`. */
export type WsFile = {
  kind: "file";
  name: string;
  getFile(): Promise<PickedFile & { size: number }>;
  createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }>;
};
/** Ce que la page utilise d'un `FileSystemDirectoryHandle`. */
export type WsDir = {
  kind: "directory";
  name: string;
  values(): AsyncIterable<WsFile | WsDir>;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<WsDir>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<WsFile>;
  removeEntry(name: string): Promise<void>;
};

type Bad = { ok: false; error: string };
export type PathCheck = { ok: true; path: string; parts: string[] } | Bad;

const REASON: Record<SkipReason, string> = {
  folder: "it is in an ignored folder (node_modules, .git, build output or a dot-folder)",
  secret: "it may hold secrets (.env, keys): never read or written",
  lockfile: "it is a lockfile",
  binary: "it is not a text file",
  "too-many": "too many files",
  total: "over the total",
  empty: "it is empty",
  unreadable: "it could not be read",
};

/** Un chemin relatif au dossier, propre ; refuse `..`, les chemins absolus, les dossiers ignorés, les secrets, le binaire. */
export function checkPath(raw: unknown): PathCheck {
  if (typeof raw !== "string") return { ok: false, error: "the path must be a string" };
  const p = raw.trim().replace(/\\/g, "/");
  if (p.length === 0) return { ok: false, error: "the path is empty" };
  if (p.length > 512) return { ok: false, error: "the path is too long" };
  if (p.startsWith("/") || p.startsWith("~") || /^[a-zA-Z]:/.test(p) || /^[a-z]+:\/\//i.test(p)) return { ok: false, error: "absolute paths are refused: give a path relative to the folder" };
  const parts = p.split("/").filter((s) => s.length > 0 && s !== ".");
  if (parts.some((s) => s === "..")) return { ok: false, error: "paths with .. are refused: stay inside the folder" };
  if (parts.length === 0) return { ok: false, error: "the path is empty" };
  if (parts.length > 32) return { ok: false, error: "the path is too deep" };
  if (parts.some((s) => /[\u0000-\u001f]/.test(s))) return { ok: false, error: "the path has control characters" };
  const path = parts.join("/");
  // skipByPath lit le premier segment comme le nom du dossier choisi : on le lui donne
  const reason = skipByPath(`root/${path}`);
  if (reason) return { ok: false, error: `${path} is refused: ${REASON[reason]}` };
  return { ok: true, path, parts };
}

async function dirOf(root: WsDir, parts: string[], create: boolean): Promise<WsDir> {
  let d = root;
  for (const s of parts) d = await d.getDirectoryHandle(s, create ? { create: true } : undefined);
  return d;
}
const isNotFound = (e: unknown) => e instanceof Error && (e.name === "NotFoundError" || /not.?found/i.test(e.message));

export type TreeEntry = { path: string; size: number };
export type Tree = { files: TreeEntry[]; skipped: Partial<Record<SkipReason, number>>; cut: boolean };

/**
 * L'arbre du dossier : les fichiers texte possibles, par ordre de chemin, sans descendre dans les dossiers ignorés.
 * `max` fichiers au plus (300 pour le contexte scellé ; glob et grep cherchent plus loin, `SEARCH_FILES_MAX`).
 */
export async function listTree(root: WsDir, max: number = FILES_MAX): Promise<Tree> {
  const files: TreeEntry[] = [];
  const skipped: Tree["skipped"] = {};
  let seen = 0;
  let cut = false;
  const walk = async (d: WsDir, prefix: string): Promise<void> => {
    const entries: Array<WsFile | WsDir> = [];
    for await (const e of d.values()) entries.push(e);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (++seen > WALK_MAX) { cut = true; return; }
      const path = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.kind === "directory") {
        if (e.name.startsWith(".") || IGNORED_FOLDERS.has(e.name)) { skipped.folder = (skipped.folder ?? 0) + 1; continue; }
        await walk(e, path);
        if (cut) return;
        continue;
      }
      const reason = skipByPath(`root/${path}`);
      if (reason) { skipped[reason] = (skipped[reason] ?? 0) + 1; continue; }
      if (files.length >= max) { skipped["too-many"] = (skipped["too-many"] ?? 0) + 1; continue; }
      let size = 0;
      try { size = (await e.getFile()).size; } catch { skipped.unreadable = (skipped.unreadable ?? 0) + 1; continue; }
      files.push({ path, size });
    }
  };
  await walk(root, "");
  return { files, skipped, cut };
}

/**
 * Ce qui part avec chaque question : l'arbre entier, et le texte des petits fichiers (16 Ko au plus chacun, sous les
 * plafonds de toujours : 256 Ko et 300 fichiers). Le modèle lit le reste avec `read_file`.
 */
export async function snapshotWorkspace(root: WsDir): Promise<Folder> {
  const tree = await listTree(root);
  const picked: PickedFile[] = [];
  for (const f of tree.files) {
    if (f.size > SMALL_FILE_BYTES) continue;
    const parts = f.path.split("/");
    const name = parts.pop() ?? "";
    try {
      const file = await (await dirOf(root, parts, false)).getFileHandle(name);
      const got = await file.getFile();
      picked.push({ name, size: got.size, webkitRelativePath: `${root.name}/${f.path}`, slice: (a, z) => got.slice(a, z) });
    } catch {
      // lu au prochain tour, ou avec read_file
    }
  }
  const folder = await readFolder(picked);
  const skipped = { ...tree.skipped };
  for (const [r, n] of Object.entries(folder.skipped)) skipped[r as SkipReason] = (skipped[r as SkipReason] ?? 0) + (n ?? 0);
  // readFolder garde le nom du dossier en tête de chaque chemin ; les outils parlent en chemins relatifs au dossier
  const files = folder.files.map((x) => ({ ...x, path: x.path.slice(root.name.length + 1) }));
  return { ...folder, files, name: root.name, loose: false, picked: tree.files.length, skipped, writable: true, tree: tree.files, treeCut: tree.cut };
}

export type ReadResult = { ok: true; path: string; text: string; size: number; truncated: boolean } | Bad;

/** Lit un fichier du dossier (texte seulement, 64 Ko au plus). */
export async function readAt(root: WsDir, rawPath: unknown): Promise<ReadResult> {
  const c = checkPath(rawPath);
  if (!c.ok) return c;
  const name = c.parts[c.parts.length - 1];
  let file: Awaited<ReturnType<WsFile["getFile"]>>;
  try {
    file = await (await (await dirOf(root, c.parts.slice(0, -1), false)).getFileHandle(name)).getFile();
  } catch (e) {
    return { ok: false, error: isNotFound(e) ? `${c.path} does not exist` : `${c.path} could not be read` };
  }
  const bytes = new Uint8Array(await file.slice(0, Math.min(file.size, FILE_MAX_BYTES)).arrayBuffer());
  if (looksBinary(bytes.subarray(0, 8000))) return { ok: false, error: `${c.path} is refused: it is not a text file` };
  const raw = new TextDecoder().decode(bytes).replace(/�$/, "");
  const kept = cutUtf8(raw, FILE_MAX_BYTES);
  return { ok: true, path: c.path, text: kept.text, size: file.size, truncated: kept.cut || file.size > FILE_MAX_BYTES };
}

/** Le contenu actuel d'un fichier en entier, ou null s'il n'existe pas ; refuse un fichier trop grand pour être réécrit. */
export async function currentText(root: WsDir, path: string): Promise<{ ok: true; text: string | null } | Bad> {
  const r = await readAt(root, path);
  if (r.ok) {
    if (r.truncated) return { ok: false, error: `${path} is larger than ${FILE_MAX_BYTES / 1024} KB: it cannot be changed from here` };
    return { ok: true, text: r.text };
  }
  if (/does not exist$/.test(r.error)) return { ok: true, text: null };
  return r;
}

/** Vérifie un contenu à écrire : du texte, 256 Ko au plus. */
export function checkContent(content: unknown): { ok: true; text: string } | Bad {
  if (typeof content !== "string") return { ok: false, error: "the content must be a string" };
  if (content.includes("\u0000")) return { ok: false, error: "the content is not text" };
  const n = new TextEncoder().encode(content).length;
  if (n > WRITE_MAX_BYTES) return { ok: false, error: `the content is ${Math.ceil(n / 1024)} KB, above the ${WRITE_MAX_BYTES / 1024} KB a write may hold` };
  return { ok: true, text: content };
}

/** Écrit un fichier (les dossiers manquants sont créés). Seulement après le clic « Apply » du visiteur. */
export async function writeAt(root: WsDir, rawPath: string, content: string): Promise<{ ok: true } | Bad> {
  const c = checkPath(rawPath);
  if (!c.ok) return c;
  const body = checkContent(content);
  if (!body.ok) return body;
  try {
    const dir = await dirOf(root, c.parts.slice(0, -1), true);
    const w = await (await dir.getFileHandle(c.parts[c.parts.length - 1], { create: true })).createWritable();
    await w.write(body.text);
    await w.close();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: `${c.path} could not be written${e instanceof Error && e.name === "NotAllowedError" ? " (the browser did not allow writing in this folder)" : ""}` };
  }
}

/** Retire un fichier créé par une modification (pour « Undo »). */
export async function removeAt(root: WsDir, rawPath: string): Promise<{ ok: true } | Bad> {
  const c = checkPath(rawPath);
  if (!c.ok) return c;
  try {
    await (await dirOf(root, c.parts.slice(0, -1), false)).removeEntry(c.parts[c.parts.length - 1]);
    return { ok: true };
  } catch {
    return { ok: false, error: `${c.path} could not be removed` };
  }
}

/** Remplace un passage exact qui doit apparaître une seule fois. */
export function applyEdit(text: string, oldString: unknown, newString: unknown): { ok: true; text: string } | Bad {
  if (typeof oldString !== "string" || typeof newString !== "string") return { ok: false, error: "old_string and new_string must be strings" };
  if (oldString.length === 0) return { ok: false, error: "old_string is empty: use write_file to write a whole file" };
  const first = text.indexOf(oldString);
  if (first < 0) return { ok: false, error: "old_string was not found in the file: read it again and copy the exact text" };
  if (text.indexOf(oldString, first + 1) >= 0) return { ok: false, error: "old_string occurs more than once: include more lines around it so it is unique" };
  return { ok: true, text: text.slice(0, first) + newString + text.slice(first + oldString.length) };
}

// ---------------------------------------------------------------- le petit diff montré sur la carte

export type DiffLine = { t: " " | "-" | "+" | "…"; text: string };
export type Diff = { lines: DiffLine[]; added: number; removed: number; more: number };

const splitLines = (s: string) => (s.length === 0 ? [] : s.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n"));

/** Les lignes du milieu en opérations (plus longue sous-suite commune, ou deux blocs si c'est trop grand). */
function middleOps(a: string[], b: string[]): DiffLine[] {
  if (a.length * b.length > 250_000) return [...a.map((text) => ({ t: "-" as const, text })), ...b.map((text) => ({ t: "+" as const, text }))];
  const n = a.length, m = b.length;
  const L: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out: DiffLine[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ t: " ", text: a[i] }); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) out.push({ t: "-", text: a[i++] });
    else out.push({ t: "+", text: b[j++] });
  }
  while (i < n) out.push({ t: "-", text: a[i++] });
  while (j < m) out.push({ t: "+", text: b[j++] });
  return out;
}

/** Un diff de lignes compact : les changements avec `context` lignes autour, « … » ailleurs, `max` lignes au plus. */
export function lineDiff(before: string | null, after: string, context = 2, max = 60): Diff {
  const a = splitLines(before ?? ""), b = splitLines(after);
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const all: DiffLine[] = [
    ...a.slice(0, pre).map((text) => ({ t: " " as const, text })),
    ...middleOps(a.slice(pre, a.length - suf), b.slice(pre, b.length - suf)),
    ...a.slice(a.length - suf).map((text) => ({ t: " " as const, text })),
  ];
  const added = all.filter((l) => l.t === "+").length, removed = all.filter((l) => l.t === "-").length;
  const keep = all.map((l, k) => l.t !== " " || all.slice(Math.max(0, k - context), k + context + 1).some((x) => x.t !== " "));
  const lines: DiffLine[] = [];
  for (let k = 0; k < all.length; k++) {
    if (keep[k]) lines.push(all[k]);
    else if (lines.length === 0 || lines[lines.length - 1].t !== "…") lines.push({ t: "…", text: "" });
  }
  const shown = lines.slice(0, max);
  return { lines: shown, added, removed, more: Math.max(0, lines.length - shown.length) };
}

// ---------------------------------------------------------------- le choix du dossier dans le navigateur

/** La phrase dite là où le navigateur ne sait pas écrire dans un dossier (Firefox, Safari, téléphones). */
export const READ_ONLY_NOTE = "Writing in the folder needs Chrome or Edge; here Sealy reads it only.";

type PickerHost = { showDirectoryPicker?: unknown; isSecureContext?: boolean };

/** Le navigateur sait-il donner un dossier en écriture (`showDirectoryPicker`, en https ou sur localhost) ? */
export function canWriteFolder(w: PickerHost = globalThis as PickerHost): boolean {
  return typeof w.showDirectoryPicker === "function" && w.isSecureContext !== false;
}

/** Demande un dossier en lecture et écriture ; null si le visiteur annule. La poignée reste en mémoire seulement. */
export async function pickWritableFolder(w: PickerHost = globalThis as PickerHost): Promise<WsDir | null> {
  if (!canWriteFolder(w)) return null;
  try {
    return (await (w.showDirectoryPicker as (o: { mode: "readwrite" }) => Promise<unknown>)({ mode: "readwrite" })) as WsDir;
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") return null;
    throw e;
  }
}
