// Le fil du chat comme celui d'un assistant de code du terminal : chaque appel d'outil est une ligne courte (l'outil, son
// argument, un résultat court comme « 3 files » ou « +2 −1 »), qui se déplie sur sa sortie entière ; la ligne d'état
// sous la saisie (le modèle, la passerelle scellée, ce que la conversation a coûté au portefeuille partagé, le dossier).
// Fonctions pures (test/codeTools.test.ts, test/chatcode.test.tsx).
import type { Proof } from "@/ai/chat";

/** Une ligne d'outil du fil. */
export type ToolRow = {
  /** Le nom de l'outil (`grep`, `read_file`, `pause_agent`…). */
  tool: string;
  /** Son argument principal, court (`src/**\/*.ts`, `dca-7`), ou "". */
  arg: string;
  /** Le résultat en quelques mots. */
  summary: string;
  /** La phrase d'avant (« read src/main.ts »), pour l'historique et les lecteurs d'écran. */
  shown: string;
  /** La sortie entière rendue au modèle, mise en forme et bornée. */
  detail: string;
  href?: string;
  ok: boolean;
};

const ARG_MAX = 80;
const DETAIL_MAX = 8000;
const clip = (s: string, n = ARG_MAX) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** L'argument principal d'un appel, d'après son nom : le chemin, le motif, l'agent, la compétence. */
export function toolArg(name: string, rawArgs: string): string {
  let a: Record<string, unknown> = {};
  try {
    const v = JSON.parse(rawArgs || "{}") as unknown;
    if (typeof v === "object" && v !== null && !Array.isArray(v)) a = v as Record<string, unknown>;
  } catch {
    return "";
  }
  const str = (k: string) => (typeof a[k] === "string" ? (a[k] as string).replace(/\s+/g, " ").trim() : "");
  switch (name) {
    case "glob":
      return clip(`${str("pattern")}${str("path") ? ` in ${str("path")}` : ""}`);
    case "grep":
      return clip(`${str("pattern")}${str("glob") ? ` (${str("glob")})` : ""}${str("path") ? ` in ${str("path")}` : ""}`);
    case "read_file": {
      const from = Number(a.offset), n = Number(a.limit);
      return clip(`${str("path")}${Number.isFinite(from) && from > 0 ? `:${from}${Number.isFinite(n) && n > 0 ? `-${from + n - 1}` : ""}` : ""}`);
    }
    case "write_file":
    case "edit_file":
      return clip(str("path"));
    case "use_skill":
      return clip(str("skill"));
    case "update_plan":
      return Array.isArray(a.steps) ? `${a.steps.length} step${a.steps.length === 1 ? "" : "s"}` : "";
    case "agent_status":
      return clip(`${str("agent")}${str("owner") ? ` of ${str("owner")}` : ""}`);
    default:
      return clip(str("agent") || str("path") || str("pattern"));
  }
}

/** La sortie d'un outil pour son volet déplié : le JSON en clair, indenté, borné à 8 000 caractères. */
export function detailText(content: string): string {
  let s = content;
  try {
    s = JSON.stringify(JSON.parse(content), null, 2);
  } catch {
    // pas du JSON : tel quel
  }
  return s.length > DETAIL_MAX ? `${s.slice(0, DETAIL_MAX)}\n… (${s.length - DETAIL_MAX} more characters)` : s;
}

/** Une ligne d'outil à partir d'un appel et de son résultat. */
export function toolRow(name: string, rawArgs: string, r: { shown: string; content: string; summary?: string; href?: string }): ToolRow {
  let ok = true;
  try {
    const j = JSON.parse(r.content) as Record<string, unknown>;
    ok = !(typeof j === "object" && j !== null && (typeof j.error === "string" || j.ok === false));
  } catch {
    ok = true;
  }
  return { tool: name.slice(0, 40), arg: toolArg(name, rawArgs), summary: clip(r.summary ?? r.shown, 90), shown: r.shown, detail: detailText(r.content), ...(r.href ? { href: r.href } : {}), ok };
}

// ---------------------------------------------------------------- ce que coûte la conversation

const micro = (usdc: string) => {
  if (!/^\d{1,12}(?:\.\d{1,6})?$/.test(usdc)) return 0n;
  const [i, f = ""] = usdc.split(".");
  return BigInt(i) * 1_000_000n + BigInt((f + "000000").slice(0, 6));
};
const usdcText = (base: bigint) => `${base / 1_000_000n}.${(base % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "").padEnd(2, "0")}`;

export type Cost = { answers: number; sealed: number; usdc: string; receipts: Array<{ receiptHash: string; receipts: number; amountUsdc: string; gateway: string; model: string }> };

/** Ce que les réponses de la conversation ont coûté au portefeuille de test partagé (les réponses d'exemple ne comptent pas). */
export function conversationCost(proofs: ReadonlyArray<Proof | undefined>): Cost {
  const real = proofs.filter((p): p is Proof => !!p && !p.example);
  const total = real.reduce((t, p) => t + micro(p.amountUsdc), 0n);
  return {
    answers: real.length,
    sealed: real.reduce((t, p) => t + p.receipts, 0),
    usdc: usdcText(total),
    receipts: real.map((p) => ({ receiptHash: p.receiptHash, receipts: p.receipts, amountUsdc: p.amountUsdc, gateway: p.gateway, model: p.model })),
  };
}
