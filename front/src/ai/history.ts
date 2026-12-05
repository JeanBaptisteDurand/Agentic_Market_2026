// L'historique des conversations, gardé dans le navigateur du visiteur seulement (`localStorage`, clés
// `sealcell-chat-…`), jamais sur nos serveurs (JB, 5/12). Une conversation garde ses lignes (questions, réponses, lignes
// du système, la preuve de chaque réponse : adresse de la passerelle, hachage du reçu) et, d'un dossier joint, son nom et
// la liste de ses chemins : jamais le texte des fichiers. Tests : test/history.test.ts.
import { BRAND } from "@/lib/brand";
import type { FolderMemo } from "@/ai/folder";
import type { Proof } from "@/ai/chat";

export const CHAT_PREFIX = `${BRAND.name}-chat-`;
const INDEX_KEY = `${CHAT_PREFIX}index`;
/** Les conversations gardées au plus (les plus anciennes partent). */
export const MAX_CHATS = 40;
/** Les lignes gardées par conversation au plus. */
export const MAX_LINES = 200;

export type SavedLine = { who: "you" | "sealy" | "sys"; text: string; role?: "code" | "proof" | "money" | "threat"; href?: string; proof?: Proof };
export type SavedChat = { id: string; title: string; createdAt: string; updatedAt: string; lines: SavedLine[]; folder: FolderMemo | null };
export type ChatSummary = { id: string; title: string; updatedAt: string };

/** Ce que `localStorage` offre (et un faux dans les tests). */
export type StoreLike = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const ID = /^[a-z0-9]{8,32}$/;

/** Un titre court : la première question. */
export const titleOf = (q: string) => (q.replace(/\s+/g, " ").trim().slice(0, 60) || "New chat");
export const newChatId = (rand: () => number = Math.random) => Array.from({ length: 16 }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(rand() * 36)]).join("");

function cleanLine(l: unknown): SavedLine | null {
  if (!isObj(l) || (l.who !== "you" && l.who !== "sealy" && l.who !== "sys") || typeof l.text !== "string") return null;
  const out: SavedLine = { who: l.who, text: l.text.slice(0, 20_000) };
  if (l.role === "code" || l.role === "proof" || l.role === "money" || l.role === "threat") out.role = l.role;
  if (typeof l.href === "string" && (l.href.startsWith("/") || l.href.startsWith("https://hashscan.io/"))) out.href = l.href;
  if (isObj(l.proof) && typeof l.proof.gateway === "string" && typeof l.proof.receiptHash === "string") {
    const p = l.proof;
    out.proof = {
      gateway: p.gateway as string, receiptHash: p.receiptHash as string,
      receipts: typeof p.receipts === "number" ? p.receipts : 1, units: typeof p.units === "number" ? p.units : 1,
      amountUsdc: typeof p.amountUsdc === "string" ? p.amountUsdc : "", model: typeof p.model === "string" ? p.model : "",
      ledgerTopic: typeof p.ledgerTopic === "string" ? p.ledgerTopic : null, ...(p.example === true ? { example: true } : {}),
    };
  }
  return out;
}

export function createHistory(store: StoreLike | null) {
  const read = (key: string): unknown => {
    try {
      const v = store?.getItem(key);
      return v ? JSON.parse(v) : null;
    } catch {
      return null;
    }
  };
  const write = (key: string, value: unknown): boolean => {
    try {
      store?.setItem(key, JSON.stringify(value));
      return store !== null;
    } catch {
      // le stockage est plein ou refusé (navigation privée) : la conversation reste à l'écran, sans être gardée
      return false;
    }
  };
  const index = (): ChatSummary[] => {
    const v = read(INDEX_KEY);
    return Array.isArray(v) ? v.filter((x): x is ChatSummary => isObj(x) && typeof x.id === "string" && ID.test(x.id) && typeof x.title === "string" && typeof x.updatedAt === "string") : [];
  };

  return {
    available: store !== null,
    /** Les conversations, la plus récente d'abord. */
    list(): ChatSummary[] {
      return index().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    load(id: string): SavedChat | null {
      if (!ID.test(id)) return null;
      const v = read(CHAT_PREFIX + id);
      if (!isObj(v) || v.id !== id || !Array.isArray(v.lines)) return null;
      const f = isObj(v.folder) && typeof v.folder.name === "string" && Array.isArray(v.folder.paths) ? { name: v.folder.name, paths: v.folder.paths.filter((p): p is string => typeof p === "string").slice(0, 300) } : null;
      return {
        id, title: typeof v.title === "string" ? v.title : "Chat",
        createdAt: typeof v.createdAt === "string" ? v.createdAt : "", updatedAt: typeof v.updatedAt === "string" ? v.updatedAt : "",
        lines: v.lines.map(cleanLine).filter((l): l is SavedLine => l !== null), folder: f,
      };
    },
    /**
     * Garde une conversation. Le dossier est réduit à son nom et ses chemins ici même (`folder` peut être le dossier
     * entier : son texte n'est jamais écrit).
     */
    save(chat: { id: string; title: string; createdAt: string; lines: readonly SavedLine[]; folder: { name: string; paths?: string[]; files?: Array<{ path: string }> } | null }, now: Date = new Date()): boolean {
      if (!ID.test(chat.id)) return false;
      const folder = chat.folder ? { name: chat.folder.name, paths: (chat.folder.paths ?? chat.folder.files?.map((f) => f.path) ?? []).slice(0, 300) } : null;
      const lines = chat.lines.slice(-MAX_LINES).map(cleanLine).filter((l): l is SavedLine => l !== null);
      const updatedAt = now.toISOString();
      const saved: SavedChat = { id: chat.id, title: chat.title, createdAt: chat.createdAt || updatedAt, updatedAt, lines, folder };
      if (!write(CHAT_PREFIX + chat.id, saved)) return false;
      const rest = index().filter((x) => x.id !== chat.id);
      const all = [{ id: chat.id, title: chat.title, updatedAt }, ...rest].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      for (const old of all.slice(MAX_CHATS)) store?.removeItem(CHAT_PREFIX + old.id);
      return write(INDEX_KEY, all.slice(0, MAX_CHATS));
    },
    remove(id: string): void {
      if (!ID.test(id)) return;
      try {
        store?.removeItem(CHAT_PREFIX + id);
      } catch {
        // rien à faire
      }
      write(INDEX_KEY, index().filter((x) => x.id !== id));
    },
    /** Efface toutes les clés `sealcell-chat-…` de ce navigateur (et rien d'autre). */
    removeAll(): void {
      if (!store) return;
      const keys: string[] = [];
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (k?.startsWith(CHAT_PREFIX)) keys.push(k);
      }
      for (const k of keys) store.removeItem(k);
    },
  };
}

export type History = ReturnType<typeof createHistory>;

/** Le `localStorage` du navigateur, ou null s'il est refusé. */
export function browserStore(): StoreLike | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const probe = `${CHAT_PREFIX}probe`;
    localStorage.setItem(probe, "1");
    localStorage.removeItem(probe);
    return localStorage;
  } catch {
    return null;
  }
}
