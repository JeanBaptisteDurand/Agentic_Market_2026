// Les pièces de la page Chat ajoutées le 5/12 au soir, dans le verre de Florent (les classes du Market : cartes, cases,
// boutons) : la carte à confirmer du fil (lancer la compétence piégée, signer une commande d'agent), le wallet compact de
// la tête de la page, l'interrupteur « Use in chat » d'une carte de compétence et la ligne « Skills in this chat ».
// Rendu pur (test/chatpage.test.ts les rend côté serveur).
import type { Service } from "@/data/market";
import { HASHSCAN } from "@/data/live";
import { shortAddress } from "@/lib/wallet";
import type { ChatWalletView } from "@/ai/useChatWallet";

export type Confirm = { key: number; title: string; lines: string[]; ok: string; skip: string };

/** Une carte à confirmer dans le fil : ce qui va se passer, puis deux choix ; une fois choisie, elle dit le choix. */
export function ConfirmCard({ c, decided, onDecide }: { c: Confirm; decided: "ok" | "skip" | undefined; onDecide: (key: number, ok: boolean) => void }) {
  return (
    <div className="mk-card mk-card-inline mk-confirm" role="group" aria-label={c.title}>
      <div>
        <p className="mk-name">{c.title}</p>
        {c.lines.map((l) => <p key={l} className="mk-desc">{l}</p>)}
      </div>
      <div className="mk-card-actions">
        {decided === undefined ? (
          <>
            <button type="button" className="btn btn-paper btn-md" onClick={() => onDecide(c.key, true)}>{c.ok}</button>
            <button type="button" className="btn btn-ghost btn-md" onClick={() => onDecide(c.key, false)}>{c.skip}</button>
          </>
        ) : <span className="mk-desc" role="status">{decided === "ok" ? `You chose: ${c.ok}` : "Skipped: nothing was done"}</span>}
      </div>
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
