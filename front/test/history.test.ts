// L'historique gardé dans le navigateur seulement : garder, relire, effacer une conversation ou toutes (et rien d'autre),
// et jamais le texte d'un dossier joint.
import { describe, expect, it } from "vitest";
import { CHAT_PREFIX, MAX_CHATS, createHistory, newChatId, titleOf, type StoreLike } from "@/ai/history";
import { readFolder } from "@/ai/folder";

function memoryStore(): StoreLike & { dump(): Record<string, string> } {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
    key: (i) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
    dump: () => Object.fromEntries(m),
  };
}
const proof = { gateway: "0x1111111111111111111111111111111111111111", receiptHash: `0x${"ab".repeat(32)}`, receipts: 1, units: 1, amountUsdc: "0.015", model: "m", ledgerTopic: "0.0.5" };
const file = (path: string, text: string) => { const b = new Blob([text]); return { name: path, size: b.size, webkitRelativePath: path, slice: (a?: number, z?: number) => b.slice(a, z) }; };

describe("the chat history", () => {
  it("saves a conversation under sealcell-chat- keys, and reads it back with each answer's proof", () => {
    const store = memoryStore();
    const h = createHistory(store);
    const id = newChatId(() => 0.5);
    expect(h.save({ id, title: titleOf("  What is   video-cut? "), createdAt: "", lines: [{ who: "you", text: "What is video-cut?" }, { who: "sealy", text: "A sealed skill.", proof }, { who: "sys", text: "Sealy read the services", role: "code", href: "/proofs" }], folder: null }, new Date("2026-12-05T18:00:00Z"))).toBe(true);
    expect(Object.keys(store.dump()).every((k) => k.startsWith(CHAT_PREFIX))).toBe(true);
    expect(CHAT_PREFIX).toBe("sealcell-chat-");
    expect(h.list()).toEqual([{ id, title: "What is video-cut?", updatedAt: "2026-12-05T18:00:00.000Z" }]);
    const back = createHistory(store).load(id);
    expect(back?.lines[1]).toEqual({ who: "sealy", text: "A sealed skill.", proof });
    expect(back?.lines[2]).toMatchObject({ role: "code", href: "/proofs" });
  });

  it("never stores a folder's text: only its name and the list of its paths", async () => {
    const store = memoryStore();
    const h = createHistory(store);
    const folder = await readFolder([file("proj/notes.md", "TOP SECRET LAUNCH PLAN"), file("proj/a.ts", "const x = 1;")]);
    h.save({ id: "abcdefgh12345678", title: "t", createdAt: "", lines: [{ who: "you", text: "q" }], folder });
    const raw = JSON.stringify(store.dump());
    expect(raw).not.toContain("TOP SECRET");
    expect(raw).not.toContain("const x");
    expect(h.load("abcdefgh12345678")?.folder).toEqual({ name: "proj", paths: ["proj/a.ts", "proj/notes.md"] });
  });

  it("deletes one conversation, or all of them, and leaves other keys alone", () => {
    const store = memoryStore();
    store.setItem("sealcell-sound", "1");
    const h = createHistory(store);
    for (const id of ["aaaaaaaa1", "bbbbbbbb2", "cccccccc3"]) h.save({ id, title: id, createdAt: "", lines: [{ who: "you", text: id }], folder: null });
    h.remove("bbbbbbbb2");
    expect(h.list().map((c) => c.id).sort()).toEqual(["aaaaaaaa1", "cccccccc3"]);
    expect(h.load("bbbbbbbb2")).toBeNull();
    h.removeAll();
    expect(h.list()).toEqual([]);
    expect(store.dump()).toEqual({ "sealcell-sound": "1" });
  });

  it("keeps the newest conversations only, and refuses odd ids", () => {
    const store = memoryStore();
    const h = createHistory(store);
    for (let i = 0; i < MAX_CHATS + 3; i++) h.save({ id: `chat${String(i).padStart(6, "0")}`, title: `${i}`, createdAt: "", lines: [], folder: null }, new Date(Date.UTC(2026, 11, 5, 0, i)));
    expect(h.list()).toHaveLength(MAX_CHATS);
    expect(h.load("chat000000")).toBeNull();
    expect(h.save({ id: "../x", title: "", createdAt: "", lines: [], folder: null })).toBe(false);
  });

  it("works without storage (private browsing): nothing kept, nothing thrown", () => {
    const h = createHistory(null);
    expect(h.available).toBe(false);
    expect(h.save({ id: "abcdefgh1", title: "t", createdAt: "", lines: [], folder: null })).toBe(false);
    expect(h.list()).toEqual([]);
  });
});
