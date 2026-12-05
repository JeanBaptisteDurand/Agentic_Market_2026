// Le carnet des modifications proposées par le modèle : chaque proposition devient une carte du chat (src/ai/ChangeCard.tsx)
// qui attend le choix du visiteur (« Apply », « Skip », ou « Apply all in this answer ») ; rien n'est écrit avant son
// clic. Une modification appliquée peut être défaite tant que la page est ouverte (le contenu d'avant reste en mémoire,
// jamais ailleurs). Quand chaque carte d'une réponse est décidée, le modèle reçoit les choix. Logique seule, sans React
// (tests : test/changes.test.ts).
import { applyProposal, undoApplied, type Applied, type Decision, type Proposal } from "@/ai/fileTools";
import type { WsDir } from "@/ai/workspace";

export type ChangeState = "pending" | "applying" | "applied" | "skipped" | "failed" | "undoing" | "undone";
export type Change = {
  key: string;
  batch: string;
  proposal: Proposal;
  state: ChangeState;
  /** Pourquoi l'écriture, ou le retour en arrière, n'a pas pu se faire. */
  error?: string;
  applied?: Applied;
};

type Batch = { keys: string[]; root: WsDir; resolve: (d: Decision[]) => void; done: boolean };

export function createChangeBook(opts: { root: () => WsDir | null; onChange?: () => void }) {
  const changes = new Map<string, Change>();
  const batches = new Map<string, Batch>();
  let n = 0;
  const changed = () => opts.onChange?.();
  const set = (key: string, patch: Partial<Change>) => {
    const c = changes.get(key);
    if (c) changes.set(key, { ...c, ...patch });
    changed();
  };
  const decisionOf = (c: Change): Decision => (c.state === "applied" || c.state === "undoing" || c.state === "undone" ? { choice: "applied" } : c.state === "failed" ? { choice: "failed", error: c.error ?? "the change could not be written" } : { choice: "skipped" });
  /** Quand plus rien n'attend dans une réponse : le modèle reçoit les choix, dans l'ordre. */
  const settle = (id: string) => {
    const b = batches.get(id);
    if (!b || b.done) return;
    const list = b.keys.map((k) => changes.get(k)!);
    if (list.some((c) => c.state === "pending" || c.state === "applying")) return;
    b.done = true;
    b.resolve(list.map(decisionOf));
  };
  const sameRoot = (batch: string) => {
    const b = batches.get(batch);
    return b !== undefined && opts.root() === b.root;
  };

  async function apply(key: string): Promise<void> {
    const c = changes.get(key);
    if (!c || c.state !== "pending") return;
    if (!sameRoot(c.batch)) { set(key, { state: "failed", error: "the folder was removed or replaced" }); settle(c.batch); return; }
    set(key, { state: "applying" });
    const r = await applyProposal(batches.get(c.batch)!.root, c.proposal).catch(() => ({ ok: false as const, error: "the browser could not write the file" }));
    set(key, r.ok ? { state: "applied", applied: r.applied } : { state: "failed", error: r.error });
    settle(c.batch);
  }

  return {
    /** Montre les propositions d'une réponse ; la promesse rend le choix du visiteur pour chacune, dans l'ordre. */
    propose(proposals: Proposal[]): { batch: string; decided: Promise<Decision[]> } {
      const root = opts.root();
      const batch = `b${++n}`;
      if (!root) return { batch, decided: Promise.resolve(proposals.map(() => ({ choice: "failed" as const, error: "no writable folder is attached" }))) };
      const keys = proposals.map((p, k) => {
        const key = `${batch}-${k}`;
        changes.set(key, { key, batch, proposal: p, state: "pending" });
        return key;
      });
      const decided = new Promise<Decision[]>((resolve) => batches.set(batch, { keys, root, resolve, done: false }));
      changed();
      if (keys.length === 0) settle(batch);
      return { batch, decided };
    },
    apply,
    skip(key: string): void {
      const c = changes.get(key);
      if (!c || c.state !== "pending") return;
      set(key, { state: "skipped" });
      settle(c.batch);
    },
    /** « Apply all in this answer » : dans l'ordre des propositions (un second remplacement du même fichier suit le premier). */
    async applyAll(batch: string): Promise<void> {
      for (const k of batches.get(batch)?.keys ?? []) await apply(k);
    },
    /** Défait une modification appliquée, si le fichier n'a pas changé depuis et si le dossier est toujours le même. */
    async undo(key: string): Promise<void> {
      const c = changes.get(key);
      if (!c || c.state !== "applied" || !c.applied) return;
      if (!sameRoot(c.batch)) { set(key, { error: "the folder was removed or replaced: not undone" }); return; }
      set(key, { state: "undoing", error: undefined });
      const r = await undoApplied(batches.get(c.batch)!.root, c.applied).catch(() => ({ ok: false as const, error: "the browser could not write the file" }));
      set(key, r.ok ? { state: "undone" } : { state: "applied", error: r.error });
    },
    /** Le dossier est retiré, ou la conversation change : ce qui attend encore est passé (le modèle l'apprend). */
    cancelPending(): void {
      for (const c of changes.values()) if (c.state === "pending") changes.set(c.key, { ...c, state: "skipped" });
      changed();
      for (const id of batches.keys()) settle(id);
    },
    list(batch: string): Change[] {
      return (batches.get(batch)?.keys ?? []).map((k) => changes.get(k)!).filter(Boolean);
    },
    get: (key: string) => changes.get(key),
  };
}

export type ChangeBook = ReturnType<typeof createChangeBook>;
