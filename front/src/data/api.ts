// Le client de l'indexeur, simulé (build-1, bloc 2). Même forme de réponses que services/api : des listes paginées
// { items, next, read_at }, des agents et des services tels que src/data/market.ts les décrit. Tant que l'indexeur
// n'est pas branché, les réponses viennent de market.ts avec une latence de lecture, et la page le dit.
// Pour voir et capturer chaque état : ?api=loading (ne répond jamais), ?api=empty (listes vides), ?api=error (échec
// de lecture, puis succès au deuxième essai), ?api=runerror (la machine scellée ne répond pas au lancement).
import { agents, services, type Agent, type Service } from "@/data/market";

export type Page<T> = { items: T[]; next: string | null; read_at: string };
export type ApiState = "loading" | "ready" | "empty" | "error";

const mode = new URLSearchParams(location.search).get("api") ?? "";
const latency = () => 500 + Math.random() * 500;
let failures = 0;

function read<T>(items: T[]): Promise<Page<T>> {
  return new Promise((res, rej) => {
    if (mode === "loading") return; // reste en lecture, pour regarder l'état de chargement
    window.setTimeout(() => {
      if (mode === "error" && failures++ < 2) { rej(new Error("The indexer did not answer.")); return; }
      res({ items: mode === "empty" ? [] : items, next: null, read_at: new Date().toISOString() });
    }, latency());
  });
}

export const api = {
  agents: (): Promise<Page<Agent>> => read(agents),
  services: (): Promise<Page<Service>> => read(services),
  /** Lancer un service dans une machine scellée. Simulé : réussit, sauf en ?api=runerror. */
  run: (id: string): Promise<{ ok: boolean; id: string }> =>
    new Promise((res) => window.setTimeout(() => res({ ok: mode !== "runerror", id }), 300)),
};
