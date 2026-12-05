// Les cartes des modifications proposées par le modèle, dans le fil du chat, dans le verre de Florent : le fichier, un
// diff de lignes compact dans sa fonte mono, « Apply » (contour) et « Skip » (fantôme) ; « Apply all in this answer »
// quand une réponse en propose plusieurs ; « Undo » après coup, tant que la page est ouverte. Rien n'est écrit avant le
// clic (src/ai/changes.ts).
import type { Change } from "@/ai/changes";
import "./changes.css";

const STATE: Record<Change["state"], string> = {
  pending: "Waiting for your choice",
  applying: "Writing…",
  applied: "Applied in your folder",
  skipped: "Skipped: nothing written",
  failed: "Not applied",
  undoing: "Undoing…",
  undone: "Undone: the file is back as it was",
};

function Card({ c, onApply, onSkip, onUndo }: { c: Change; onApply: () => void; onSkip: () => void; onUndo: () => void }) {
  const p = c.proposal;
  const what = p.before === null ? "new file" : p.kind === "edit" ? "edit" : "rewrite";
  return (
    <div className={`mk-change is-${c.state}`} role="group" aria-label={`Proposed ${what} of ${p.path}`} data-change={c.state}>
      <div className="mk-change-head">
        <code className="mk-change-path" title={p.path}>{p.path}</code>
        <span className="mk-change-kind">{what}</span>
        <span className="mk-change-count"><span className="mk-diff-add">+{p.diff.added}</span> <span className="mk-diff-del">−{p.diff.removed}</span></span>
      </div>
      <pre className="mk-diff" role="region" tabIndex={0} aria-label={`Changes to ${p.path}`} data-lenis-prevent>
        {p.diff.lines.map((l, k) => (
          <span key={k} className={l.t === "+" ? "mk-diff-add" : l.t === "-" ? "mk-diff-del" : l.t === "…" ? "mk-diff-gap" : undefined}>
            {l.t === "…" ? "…" : `${l.t} ${l.text}`}{"\n"}
          </span>
        ))}
        {p.diff.more > 0 && <span className="mk-diff-gap">… {p.diff.more} more line{p.diff.more === 1 ? "" : "s"}{"\n"}</span>}
      </pre>
      <div className="mk-change-foot">
        {c.state === "pending" && (
          <>
            <button type="button" className="btn btn-line btn-md" onClick={onApply} aria-label={`Apply the change to ${p.path}`}>Apply</button>
            <button type="button" className="btn btn-ghost btn-md" onClick={onSkip} aria-label={`Skip the change to ${p.path}`}>Skip</button>
          </>
        )}
        {c.state === "applied" && <button type="button" className="btn btn-ghost btn-md" onClick={onUndo} aria-label={`Undo the change to ${p.path}`}>Undo</button>}
        <p className="mk-change-state" aria-live="polite">{STATE[c.state]}{c.error ? `: ${c.error}` : ""}</p>
      </div>
    </div>
  );
}

/** Les cartes d'une réponse du modèle. */
export function ChangeBatch({ changes, onApply, onSkip, onUndo, onApplyAll }: { changes: Change[]; onApply: (key: string) => void; onSkip: (key: string) => void; onUndo: (key: string) => void; onApplyAll: () => void }) {
  const pending = changes.filter((c) => c.state === "pending").length;
  return (
    <div className="mk-changes" data-front-changes>
      <div className="mk-changes-head">
        <p>{changes.length === 1 ? "Sealy proposes a change. Nothing is written until you apply it." : `Sealy proposes ${changes.length} changes. Nothing is written until you apply them.`}</p>
        {changes.length > 1 && pending > 1 && <button type="button" className="btn btn-line btn-md" onClick={onApplyAll}>Apply all in this answer</button>}
      </div>
      {changes.map((c) => <Card key={c.key} c={c} onApply={() => onApply(c.key)} onSkip={() => onSkip(c.key)} onUndo={() => onUndo(c.key)} />)}
    </div>
  );
}
