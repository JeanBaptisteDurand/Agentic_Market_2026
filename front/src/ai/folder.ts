// Le dossier de travail du visiteur, lu dans son navigateur (JB, 5/12 : « le visiteur ajoute un dossier à côté du chat,
// et l'IA a le contexte de ce dossier »). Fonctions pures sur des fichiers à la forme de `File` (tests : test/folder.test.ts).
// Rien n'est gardé ailleurs qu'en mémoire : ni localStorage, ni envoi en clair. Le texte ne quitte le navigateur que
// scellé à la clé admise de la passerelle d'IA (src/ai/chat.ts).

/** 64 Ko par fichier au plus (le reste est coupé, et c'est dit). */
export const FILE_MAX_BYTES = 64 * 1024;
/** 256 Ko de texte en tout au plus. */
export const TOTAL_MAX_BYTES = 256 * 1024;
/** 300 fichiers listés au plus. */
export const FILES_MAX = 300;
/** Les premiers octets lus pour reconnaître un fichier binaire (un octet NUL). */
const SNIFF_BYTES = 8000;

/** Les dossiers jamais lus (en plus de tout dossier dont le nom commence par un point). */
export const IGNORED_FOLDERS = new Set(["node_modules", ".git", "dist", "build", ".next", "vendor", "target", "__pycache__", "coverage", "out"]);
/** Les fichiers de verrouillage des gestionnaires de paquets : longs, sans intérêt pour une question. */
const LOCKFILES = new Set(["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock", "cargo.lock", "poetry.lock", "pipfile.lock", "composer.lock", "gemfile.lock", "go.sum", "flake.lock", "uv.lock", "npm-shrinkwrap.json"]);
/** Les extensions binaires connues : écartées sans être lues. */
const BINARY_EXT = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico", "icns", "tif", "tiff", "psd", "heic",
  "mp3", "mp4", "m4a", "mov", "avi", "mkv", "webm", "wav", "flac", "ogg", "opus",
  "zip", "gz", "tgz", "bz2", "xz", "7z", "rar", "tar", "zst", "jar", "war",
  "woff", "woff2", "ttf", "otf", "eot",
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "key", "numbers", "pages",
  "exe", "dll", "so", "dylib", "bin", "o", "a", "class", "pyc", "wasm", "node",
  "sqlite", "sqlite3", "db", "glb", "gltf", "fbx", "blend", "dmg", "iso", "img",
]);
/** Des fichiers qui portent souvent des secrets : jamais lus, même scellés (on ne demande pas au visiteur d'y penser). */
const SECRET = /^(?:\.env(?:\..*)?|.*\.(?:pem|p12|pfx|keystore|jks)|id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?|\.npmrc|\.netrc|credentials(?:\.json)?)$/i;

export type SkipReason = "folder" | "binary" | "lockfile" | "secret" | "too-many" | "total" | "empty" | "unreadable";
export const SKIP_LABEL: Record<SkipReason, string> = {
  folder: "in an ignored folder (node_modules, .git, build output, dot-folders)",
  binary: "not text",
  lockfile: "lockfiles",
  secret: "possible secrets (.env, keys)",
  "too-many": `over ${FILES_MAX} files`,
  total: `over the ${TOTAL_MAX_BYTES / 1024} KB total`,
  empty: "empty",
  unreadable: "could not be read",
};

/** Ce dont le filtre a besoin d'un fichier : `File` du navigateur (avec `webkitRelativePath` pour un dossier). */
export type PickedFile = {
  name: string;
  size: number;
  webkitRelativePath?: string;
  slice(start?: number, end?: number): { arrayBuffer(): Promise<ArrayBuffer> };
};

export type FolderFile = {
  path: string;
  /** La taille du fichier sur le disque. */
  size: number;
  text: string;
  /** Coupé à 64 Ko, ou au reste du total. */
  truncated: boolean;
};

export type Folder = {
  name: string;
  files: FolderFile[];
  skipped: Partial<Record<SkipReason, number>>;
  /** Octets de texte gardés (UTF-8). */
  totalBytes: number;
  /** Les fichiers choisis par le visiteur, avant le filtre. */
  picked: number;
  /** Des fichiers choisis un à un (pas un dossier) : `name` est alors « picked files ». */
  loose: boolean;
  /** Un dossier choisi en écriture (src/ai/workspace.ts) : le modèle peut lire le reste et proposer des modifications. */
  writable?: boolean;
  /** L'arbre entier d'un dossier en écriture (les fichiers texte possibles, avec leur taille). */
  tree?: Array<{ path: string; size: number }>;
  /** L'arbre s'est arrêté avant la fin (un dossier immense). */
  treeCut?: boolean;
};

const pathOf = (f: PickedFile) => (f.webkitRelativePath && f.webkitRelativePath.length > 0 ? f.webkitRelativePath : f.name).replace(/\\/g, "/");

/** Pourquoi un fichier est écarté d'après son seul chemin (sans le lire), ou null. */
export function skipByPath(path: string): SkipReason | null {
  const parts = path.split("/").filter((p) => p.length > 0);
  const file = parts.pop() ?? "";
  // le premier segment d'un dossier choisi est le dossier lui-même : il peut porter n'importe quel nom
  const folders = parts.length > 0 && path.includes("/") ? parts.slice(1) : parts;
  if (folders.some((d) => d.startsWith(".") || IGNORED_FOLDERS.has(d))) return "folder";
  if (SECRET.test(file)) return "secret";
  const lower = file.toLowerCase();
  if (LOCKFILES.has(lower) || lower.endsWith(".lock")) return "lockfile";
  const ext = lower.includes(".") ? lower.slice(lower.lastIndexOf(".") + 1) : "";
  if (BINARY_EXT.has(ext)) return "binary";
  return null;
}

/** Un début de fichier binaire : un octet NUL, ou de l'UTF-8 invalide (le dernier caractère peut être coupé). */
export function looksBinary(head: Uint8Array): boolean {
  if (head.includes(0)) return true;
  // un caractère UTF-8 coupé à la fin du morceau lu n'est pas une faute : on retire jusqu'à 3 octets de suite
  let end = head.length;
  for (let k = 0; k < 3 && end > 0 && (head[end - 1] & 0xc0) === 0x80; k++) end--;
  if (end > 0 && head[end - 1] >= 0xc0) end--;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(head.subarray(0, end));
    return false;
  } catch {
    return true;
  }
}

/** Coupe un texte à `max` octets UTF-8 au plus, sans casser un caractère. */
export function cutUtf8(text: string, max: number): { text: string; bytes: number; cut: boolean } {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= max) return { text, bytes: bytes.length, cut: false };
  let end = max;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  const kept = new TextDecoder().decode(bytes.subarray(0, end));
  return { text: kept, bytes: end, cut: true };
}

const add = (o: Folder["skipped"], r: SkipReason, n = 1) => { o[r] = (o[r] ?? 0) + n; };

/** Le nom du dossier : le premier segment des chemins (un dossier choisi), sinon « N files ». */
function folderName(paths: string[]): { name: string; loose: boolean } {
  const first = paths.map((p) => (p.includes("/") ? p.split("/")[0] : null));
  const root = first[0];
  if (root && first.every((r) => r === root)) return { name: root, loose: false };
  return { name: "picked files", loose: true };
}

/**
 * Lit les fichiers choisis : garde le texte, écarte le reste avec sa raison. Par ordre de chemin ; un fichier au-delà
 * de 64 Ko est coupé, le total s'arrête à 256 Ko (le fichier qui le dépasse est coupé au reste), 300 fichiers au plus.
 */
export async function readFolder(picked: readonly PickedFile[]): Promise<Folder> {
  const all = [...picked].map((f) => ({ f, path: pathOf(f) })).sort((a, b) => a.path.localeCompare(b.path));
  const out: Folder = { ...folderName(all.map((x) => x.path)), files: [], skipped: {}, totalBytes: 0, picked: picked.length };
  for (const { f, path } of all) {
    const reason = skipByPath(path);
    if (reason) { add(out.skipped, reason); continue; }
    if (f.size === 0) { add(out.skipped, "empty"); continue; }
    if (out.files.length >= FILES_MAX) { add(out.skipped, "too-many"); continue; }
    const room = TOTAL_MAX_BYTES - out.totalBytes;
    if (room <= 0) { add(out.skipped, "total"); continue; }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await f.slice(0, Math.min(f.size, FILE_MAX_BYTES)).arrayBuffer());
    } catch {
      add(out.skipped, "unreadable");
      continue;
    }
    if (looksBinary(bytes.subarray(0, SNIFF_BYTES))) { add(out.skipped, "binary"); continue; }
    // le dernier caractère d'un morceau coupé peut être incomplet : le décodeur non strict le remplace, cutUtf8 le retire
    const raw = new TextDecoder().decode(bytes).replace(/�$/, "");
    const kept = cutUtf8(raw, Math.min(room, FILE_MAX_BYTES));
    out.files.push({ path, size: f.size, text: kept.text, truncated: kept.cut || f.size > FILE_MAX_BYTES });
    out.totalBytes += kept.bytes;
  }
  return out;
}

/** Combien de fichiers écartés en tout. */
export const skippedCount = (f: Folder) => Object.values(f.skipped).reduce((a, b) => a + (b ?? 0), 0);

/** Une taille lisible : 812 B, 4.2 KB, 1.3 MB. */
export function sizeText(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Le chemin d'un fichier relatif au dossier : readFolder garde le nom du dossier en tête de chaque chemin d'un dossier
 * choisi (pas des fichiers choisis un à un, ni d'un instantané du dossier en écriture, déjà relatif). Le contexte scellé
 * et les outils de code parlent tous deux en chemins relatifs (revue de #128, F3).
 */
export function relativePath(f: Pick<Folder, "loose" | "writable">, p: string): string {
  return f.loose || f.writable ? p : p.slice(p.indexOf("/") + 1);
}

/** Le texte du dossier dans le message système : chaque fichier sous son chemin (relatif au dossier), les coupures dites. */
export function folderContext(f: Folder): string {
  const left = skippedCount(f);
  const head = `The visitor's working folder "${f.name}"${f.loose ? "" : " (the paths below are relative to it)"}: ${f.files.length} text file${f.files.length === 1 ? "" : "s"}, ${sizeText(f.totalBytes)} of text${left ? `, ${left} other file${left === 1 ? "" : "s"} left out (${Object.entries(f.skipped).map(([r, n]) => `${n} ${SKIP_LABEL[r as SkipReason]}`).join("; ")})` : ""}.`;
  const body = f.files.map((x) => `=== ${relativePath(f, x.path)} (${sizeText(x.size)}${x.truncated ? `, truncated to the first ${sizeText(new TextEncoder().encode(x.text).length)}` : ""}) ===\n${x.text}`);
  if (!f.tree) return [head, ...body].join("\n\n");
  // un dossier en écriture : l'arbre entier, puis le texte des petits fichiers ; le reste se lit avec read_file
  const shown = new Set(f.files.filter((x) => !x.truncated).map((x) => x.path));
  const others = f.tree.filter((x) => !shown.has(x.path));
  const tree = `The folder's tree (${f.tree.length} text file${f.tree.length === 1 ? "" : "s"}${f.treeCut ? ", the listing stopped early: the folder is very large" : ""}):\n${f.tree.map((x) => `${x.path} (${sizeText(x.size)})`).join("\n")}`;
  const note = others.length ? `Not shown in full below (read them with read_file when needed): ${others.length} file${others.length === 1 ? "" : "s"}.` : "Every text file is shown in full below.";
  return [head, tree, note, ...body].join("\n\n");
}

/** Ce qu'une conversation garde du dossier : son nom et la liste de ses chemins, jamais son texte. */
export type FolderMemo = { name: string; paths: string[] };
export const folderMemo = (f: Folder): FolderMemo => ({ name: f.name, paths: f.files.map((x) => x.path) });
