// Les pièces de la page Chat ajoutées le 5/12 au soir, dans le verre de Florent (les classes du Market : cartes, cases,
// boutons) : la carte à confirmer du fil (lancer la compétence piégée, signer une commande d'agent), le wallet compact de
// la tête de la page, l'interrupteur « Use in chat » d'une carte de compétence et la ligne « Skills in this chat ».
// Rendu pur (test/chatpage.test.ts et test/chatlaunch.test.tsx les rendent côté serveur).
// Depuis le 5/12 (23 h 10) : la carte du plan d'un lancement d'agent (un champ obligatoire, le nom de l'agent tapé, avant
// que le bouton ne s'allume : la règle I15, comme `fleet_launch`) et les lignes de ses étapes (src/ai/launchChat.ts).
import { useState } from "react";
import type { Service } from "@/data/market";
import { HASHSCAN } from "@/data/live";
import { shortAddress } from "@/lib/wallet";
import type { ChatWalletView } from "@/ai/useChatWallet";
import type { LaunchView } from "@/ai/launchChat";

/** `typeName` : le texte que le visiteur doit taper avant que le bouton ne s'allume (le nom de l'agent à lancer). */
export type Confirm = { key: number; title: string; lines: string[]; ok: string; skip: string; typeName?: string };

/** Le nom tapé correspond-il (aux blancs du bord près, la casse comptée) ? */
export const typedMatches = (typed: string, name: string): boolean => typed.trim() === name;

/** Une carte à confirmer dans le fil : ce qui va se passer, puis deux choix ; une fois choisie, elle dit le choix. */
export function ConfirmCard({ c, decided, onDecide, initialTyped = "" }: { c: Confirm; decided: "ok" | "skip" | undefined; onDecide: (key: number, ok: boolean) => void; initialTyped?: string }) {
  const [typed, setTyped] = useState(initialTyped);
  const ready = c.typeName === undefined || typedMatches(typed, c.typeName);
  const field = `mk-confirm-${c.key}`;
  return (
    <div className="mk-card mk-card-inline mk-confirm" role="group" aria-label={c.title}>
      <div>
        <p className="mk-name">{c.title}</p>
        {c.lines.map((l) => <p key={l} className="mk-desc">{l}</p>)}
        {c.typeName !== undefined && decided === undefined && (
          <p className="mk-desc mk-typename">
            <label htmlFor={field}>Type <code>{c.typeName}</code> to confirm</label>{" "}
            <input id={field} className="mk-search" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} required aria-required="true" onKeyDown={(e) => { if (e.key === "Enter" && ready) onDecide(c.key, true); }} />
          </p>
        )}
      </div>
      <div className="mk-card-actions">
        {decided === undefined ? (
          <>
            <button type="button" className="btn btn-paper btn-md" disabled={!ready} onClick={() => { if (ready) onDecide(c.key, true); }}>{c.ok}</button>
            <button type="button" className="btn btn-ghost btn-md" onClick={() => onDecide(c.key, false)}>{c.skip}</button>
          </>
        ) : <span className="mk-desc" role="status">{decided === "ok" ? `You chose: ${c.ok}` : c.typeName !== undefined ? "Cancelled: nothing was signed" : "Skipped: nothing was done"}</span>}
      </div>
    </div>
  );
}

const STEP_MARK = { todo: "to do", run: "in progress", done: "done", failed: "stopped" } as const;

/** Les étapes d'un lancement, une ligne chacune, avec leurs liens HashScan ; puis la fin, ou l'arrêt et comment reprendre. */
export function LaunchSteps({ v }: { v: LaunchView }) {
  const done = v.steps.filter((s) => s.status === "done").length;
  return (
    <div className="tr-plan tr-launch" role="group" aria-label={`Launch of ${v.name}`} data-launch={v.name}>
      <p className="tr-plan-h">Launch {v.name} <span>{done}/{v.steps.length} steps</span></p>
      <ol>
        {v.steps.map((s) => (
          <li key={s.id} className={`is-${s.status === "run" ? "in_progress" : s.status}`} data-step={s.id}>
            <span className="tr-box" aria-hidden="true" />
            <span>
              {s.label}<span className="sr-only">: {STEP_MARK[s.status]}</span>
              {s.links.map((l) => <a key={l.href} className="tr-link tr-launch-link" href={l.href} target="_blank" rel="noreferrer">{l.text}</a>)}
            </span>
          </li>
        ))}
      </ol>
      {v.error && <p className="tr-launch-end is-failed" role="status">{v.error}</p>}
      {v.end && (
        <p className="tr-launch-end" role="status">
          {v.name} is live: <a href={v.end.page}>its page</a>
          {v.end.journalTopic && <>, its journal <a href={`${HASHSCAN}/topic/${v.end.journalTopic}`} target="_blank" rel="noreferrer">{v.end.journalTopic}</a></>}
          {v.end.agentAccount && <>, its account <a href={`${HASHSCAN}/account/${v.end.agentAccount}`} target="_blank" rel="noreferrer">{v.end.agentAccount}</a></>}. Its birth certificate is checked: {v.end.certificate}.
        </p>
      )}
    </div>
  );
}

/** Le wallet, en compact dans la tête de la page : la même connexion en lecture que la page Publish. */
export function WalletChip({ view: v, onConnect, onSwitch, onDisconnect, onRetry }: { view: ChatWalletView; onConnect: () => void; onSwitch: () => void; onDisconnect: () => void; onRetry?: () => void }) {
  if (v.state === "connected" || v.state === "wrong-chain") {
    const who = v.account ?? shortAddress(v.address);
    const note = v.reading ? ", reading…" : v.accountFailed ? " (could not read its Hedera account)" : v.account ? "" : " (no Hedera account yet)";
    return (
      <div className="mk-wallet" data-front-free aria-live="polite">
        <span className="mk-sim calm">Wallet <a href={`${HASHSCAN}/account/${v.account ?? v.address}`} target="_blank" rel="noreferrer">{who}</a>{note}{v.state === "wrong-chain" ? ", on another network" : ""} </span>
        {v.accountFailed && onRetry && <button type="button" className="btn btn-ghost btn-md" onClick={onRetry}>Retry</button>}
        {v.state === "wrong-chain" && <button type="button" className="btn btn-line btn-md" onClick={onSwitch}>Switch to Hedera testnet</button>}
        <button type="button" className="btn btn-ghost btn-md" onClick={onDisconnect}>Disconnect</button>
      </div>
    );
  }
  return (
    <div className="mk-wallet" data-front-free aria-live="polite">
      {v.state === "none" ? (
        <span className="mk-sim calm">No browser wallet: agents are read only here</span>
      ) : (
        <>
          {v.state === "error" && <span className="mk-sim calm">{v.message} </span>}
          <button type="button" className="btn btn-line btn-md" disabled={v.state === "connecting"} onClick={onConnect}>{v.state === "connecting" ? "Connecting…" : "Connect wallet"}</button>
        </>
      )}
    </div>
  );
}

/** L'interrupteur d'une carte de compétence : une vraie case (rôle switch), au clavier et au lecteur d'écran. */
export function SkillSwitch({ s, on, onChange }: { s: Service; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="mk-check mk-use" data-front-free>
      <input type="checkbox" role="switch" checked={on} onChange={(e) => onChange(e.target.checked)} />
      Use in chat<span className="sr-only">: {s.name}</span>
    </label>
  );
}

/** La ligne du chat qui dit quelles compétences Sealy peut utiliser, avec le lien vers les interrupteurs. */
export function SkillsLine({ skills, onOpen }: { skills: Service[] | null; onOpen: () => void }) {
  return (
    <p className="mk-free" data-front-free data-chat-skills>
      Skills in this chat: {skills === null ? "…" : skills.length ? skills.map((s) => s.name).join(", ") : "none"}.{" "}
      <a href="#mk-services-h" onClick={(e) => { e.preventDefault(); onOpen(); }}>Switch skills on or off</a>
    </p>
  );
}
