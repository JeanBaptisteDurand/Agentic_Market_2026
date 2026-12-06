// Les pièces « terminal » du chat (JB, 5/12, 23 h : « exactement comme si c'était Claude Code ou OpenCode, en ligne »),
// dans le verre de Florent : la ligne d'un appel d'outil (dépliable sur sa sortie), la liste du plan, la réponse d'une
// commande « / », le menu des commandes, la ligne d'état sous la saisie, et la saisie elle-même (Entrée envoie,
// Maj+Entrée va à la ligne, ↑ et ↓ rappellent les invites, Échap interrompt). La logique des touches est une fonction
// pure (`promptKey`), testée sans navigateur (test/chatcode.test.tsx).
import { useEffect, useRef, useState } from "react";
import type { ToolRow } from "@/ai/transcript";
import type { PlanItem } from "@/ai/plan";
import { matchSlash, type SlashCommand, type SlashOut } from "@/ai/slash";
import "./terminal.css";

/** Une ligne d'outil : l'outil, son argument, son résultat court ; déployée, sa sortie entière. */
export function ToolRowView({ row }: { row: ToolRow }) {
  return (
    <details className={`tr-row${row.ok ? "" : " is-failed"}`} data-tool={row.tool}>
      <summary>
        <span className="tr-mark" aria-hidden="true" />
        <span className="tr-tool">{row.tool}</span>
        {row.arg && <code className="tr-arg">{row.arg}</code>}
        <span className="tr-sum"><span aria-hidden="true">· </span>{row.summary}</span>
        <span className="sr-only">: {row.shown}. Show the full output</span>
      </summary>
      <div className="tr-detail">
        {row.href && <a className="tr-link" href={row.href} target={row.href.startsWith("/") ? undefined : "_blank"} rel="noreferrer">{row.href.startsWith("/") ? `Open ${row.href}` : "See it on HashScan"}</a>}
        <pre tabIndex={0} aria-label={`Output of ${row.tool}`} data-lenis-prevent>{row.detail}</pre>
      </div>
    </details>
  );
}

const MARK: Record<PlanItem["status"], string> = { pending: "pending", in_progress: "in progress", done: "done" };

/** La liste du plan, telle que le modèle vient de l'écrire. */
export function PlanView({ items }: { items: PlanItem[] }) {
  if (items.length === 0) return <p className="tr-plan-empty">Plan cleared.</p>;
  return (
    <div className="tr-plan" role="group" aria-label="Sealy's plan">
      <p className="tr-plan-h">Plan <span>{items.filter((i) => i.status === "done").length}/{items.length} done</span></p>
      <ol>
        {items.map((i, k) => (
          <li key={k} className={`is-${i.status}`}><span className="tr-box" aria-hidden="true" /><span className="sr-only">{MARK[i.status]}: </span>{i.text}</li>
        ))}
      </ol>
    </div>
  );
}

/** La réponse d'une commande « / » : un titre, puis ses lignes (un lien, une commande à copier). */
export function SlashBlock({ out, copied, onCopy }: { out: SlashOut; copied: string | null; onCopy: (t: string) => void }) {
  return (
    <div className="tr-cmd" role="group" aria-label={out.title}>
      <p className="tr-cmd-h">{out.title}</p>
      <ul>
        {out.rows.map((r, k) => (
          <li key={k} className={r.tone ? `tone-${r.tone}` : undefined}>
            {r.href ? <a href={r.href} target={r.href.startsWith("/") ? undefined : "_blank"} rel="noreferrer">{r.text}</a> : r.text}
            {r.code && (
              <span className="tr-code"><code>{r.code}</code><button type="button" className="btn btn-ghost btn-md" onClick={() => onCopy(r.code!)} aria-live="polite">{copied === r.code ? "Copied" : "Copy"}</button></span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** La ligne d'état sous la saisie : le modèle, la passerelle scellée, ce que la conversation a coûté, le dossier. */
export function StatusLine(p: { model: string | null; gateway: string | null; sealed: number; usdc: string; folder: { name: string; writable: boolean } | null; busy: boolean; demo: boolean; /** les réponses scellées de cette page dans l'heure, et le plafond horaire du relais (revue de #128, F4) */ hour?: { used: number; max: number } | null }) {
  const parts: string[] = [];
  if (p.demo) parts.push("example data, no model");
  else parts.push(p.model ?? "script only");
  if (p.gateway) parts.push(`sealed to ${p.gateway.slice(0, 6)}…${p.gateway.slice(-4)}`);
  parts.push(`${p.sealed} sealed answer${p.sealed === 1 ? "" : "s"}, ${p.usdc} USDC paid by our shared test wallet`);
  if (p.hour && !p.demo) parts.push(`${Math.min(p.hour.used, p.hour.max)} of ${p.hour.max} sealed answers this hour from this page${p.hour.used >= p.hour.max ? ": the next ones wait" : ""}`);
  parts.push(p.folder ? `${p.folder.name} (${p.folder.writable ? "edit" : "read"})` : "no folder");
  return (
    <p className="tr-status" data-front-free data-chat-status>
      {parts.map((x, k) => <span key={k}>{x}</span>)}
      <span className="tr-keys">{p.busy ? "esc to stop" : "/ for commands"}</span>
    </p>
  );
}

// ---------------------------------------------------------------- la saisie

export type KeyAction = "send" | "newline" | "menu-up" | "menu-down" | "menu-pick" | "menu-close" | "recall-prev" | "recall-next" | "stop" | null;

/**
 * Ce que fait une touche dans la saisie : le menu des commandes d'abord (flèches, Entrée et Tab choisissent, Échap le
 * ferme), puis Échap qui interrompt la réponse en cours, Entrée qui envoie (Maj+Entrée : une ligne), ↑ au début et
 * ↓ à la fin qui rappellent les invites.
 */
export function promptKey(k: { key: string; shift: boolean; composing?: boolean; menu: number; busy: boolean; caretAtStart: boolean; caretAtEnd: boolean }): KeyAction {
  if (k.composing) return null;
  if (k.menu > 0) {
    if (k.key === "ArrowUp") return "menu-up";
    if (k.key === "ArrowDown") return "menu-down";
    if ((k.key === "Enter" && !k.shift) || k.key === "Tab") return "menu-pick";
    if (k.key === "Escape") return "menu-close";
  }
  if (k.key === "Escape") return k.busy ? "stop" : null;
  if (k.key === "Enter") return k.shift ? "newline" : "send";
  if (k.key === "ArrowUp" && k.caretAtStart) return "recall-prev";
  if (k.key === "ArrowDown" && k.caretAtEnd) return "recall-next";
  return null;
}

/** Le menu des commandes, au-dessus de la saisie (une liste d'options que la saisie pilote). */
export function SlashMenu({ items, active, onPick }: { items: SlashCommand[]; active: number; onPick: (c: SlashCommand) => void }) {
  return (
    <ul className="tr-menu" id="mk-slash-menu" role="listbox" aria-label="Commands">
      {items.map((c, k) => (
        <li key={c.name} id={`mk-slash-${c.name}`} role="option" aria-selected={k === active} className={k === active ? "is-active" : undefined}
          onMouseDown={(e) => { e.preventDefault(); onPick(c); }}>
          <span className="tr-menu-name">/{c.name}{c.hint ?? c.args ? <span className="tr-menu-args"> {c.hint ?? c.args}</span> : null}</span>
          <span className="tr-menu-desc">{c.description}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * La saisie : un texte sur plusieurs lignes, le menu « / », le rappel des invites, Envoyer ou Stop. `onSubmit` reçoit le
 * texte (une commande « / » ou une question) ; `onStop` interrompt la réponse en cours.
 */
export function PromptBox(p: { value: string; onChange: (v: string) => void; onSubmit: (text: string) => void; onStop: () => void; busy: boolean; stoppable: boolean; placeholder: string; recall: readonly string[] }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [active, setActive] = useState(0);
  const [closedFor, setClosedFor] = useState<string | null>(null);
  const back = useRef(-1);
  const draft = useRef("");
  const items = closedFor === p.value ? [] : matchSlash(p.value);
  const menu = items.length;
  const at = Math.min(active, Math.max(0, menu - 1));
  useEffect(() => { setActive(0); }, [p.value]);
  // le menu ouvert : le phoque s'écarte (au téléphone, sa tête couvrait le menu et prenait ses touchers : chat-3)
  const menuOpen = menu > 0;
  useEffect(() => {
    if (!menuOpen) return;
    document.documentElement.setAttribute("data-slash-menu", "");
    return () => document.documentElement.removeAttribute("data-slash-menu");
  }, [menuOpen]);
  // la hauteur suit le texte, jusqu'à 8 lignes
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 196)}px`;
  }, [p.value]);
  const pick = (c: SlashCommand) => {
    // une commande à arguments : on la complète ; sinon elle part tout de suite
    if (c.args && !c.args.startsWith("[")) { p.onChange(`/${c.name} `); ref.current?.focus(); return; }
    p.onChange("");
    p.onSubmit(`/${c.name}`);
  };
  const recall = (dir: -1 | 1) => {
    const list = p.recall;
    if (list.length === 0) return false;
    if (back.current === -1) { if (dir === 1) return false; draft.current = p.value; back.current = list.length; }
    const next = back.current + dir;
    if (next < 0) return true;
    // une commande rappelée n'ouvre pas le menu : ↑ continue de remonter (revue de #128, F10)
    if (next >= list.length) { back.current = -1; setClosedFor(draft.current); p.onChange(draft.current); return true; }
    back.current = next;
    setClosedFor(list[next]);
    p.onChange(list[next]);
    return true;
  };
  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    const before = el.value.slice(0, el.selectionStart);
    const after = el.value.slice(el.selectionEnd);
    const a = promptKey({ key: e.key, shift: e.shiftKey, composing: e.nativeEvent.isComposing, menu, busy: p.busy && p.stoppable, caretAtStart: !before.includes("\n"), caretAtEnd: !after.includes("\n") });
    switch (a) {
      case "menu-up": e.preventDefault(); setActive((at - 1 + menu) % menu); return;
      case "menu-down": e.preventDefault(); setActive((at + 1) % menu); return;
      case "menu-pick": e.preventDefault(); pick(items[at]); return;
      case "menu-close": e.preventDefault(); setClosedFor(p.value); return;
      case "stop": e.preventDefault(); p.onStop(); return;
      case "send": e.preventDefault(); if (!p.busy && p.value.trim()) { back.current = -1; p.onSubmit(p.value); } return;
      case "recall-prev": if (recall(-1)) e.preventDefault(); return;
      case "recall-next": if (back.current !== -1 && recall(1)) e.preventDefault(); return;
      default: return;
    }
  };
  return (
    <form className="mk-input tr-input" data-front-free onSubmit={(e) => { e.preventDefault(); if (!p.busy && p.value.trim()) { back.current = -1; p.onSubmit(p.value); } }}>
      {menu > 0 && <SlashMenu items={items} active={at} onPick={pick} />}
      <label className="sr-only" htmlFor="mk-q">Ask Sealy, or type / for commands</label>
      <textarea ref={ref} id="mk-q" className="mk-prompt" rows={1} value={p.value} maxLength={4000} spellCheck={false}
        onChange={(e) => { back.current = -1; setClosedFor(null); p.onChange(e.target.value); }} onKeyDown={onKey}
        placeholder={p.placeholder} autoComplete="off" aria-autocomplete="list" aria-controls={menu > 0 ? "mk-slash-menu" : undefined}
        aria-activedescendant={menu > 0 ? `mk-slash-${items[at].name}` : undefined} aria-describedby="mk-q-keys" />
      <span id="mk-q-keys" className="sr-only">Enter sends, Shift+Enter starts a new line, the up arrow recalls your earlier prompts, Escape stops an answer.</span>
      {p.busy && p.stoppable
        ? <button className="btn btn-md btn-line" type="button" onClick={p.onStop}>Stop</button>
        : <button className={`btn btn-md ${p.value.trim() && !p.busy ? "btn-paper" : "btn-line"}`} type="submit" disabled={!p.value.trim() || p.busy} aria-busy={p.busy || undefined}>{p.busy ? "Wait" : "Send"}</button>}
    </form>
  );
}
