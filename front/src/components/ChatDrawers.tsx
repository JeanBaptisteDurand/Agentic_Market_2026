// Les deux tiroirs du chat du Market, posés sur le fil de la console, dans le verre de Florent : le dossier de travail
// (lu dans le navigateur, scellé vers la passerelle seulement) et l'historique des conversations (gardé dans le
// navigateur seulement). Mêmes jetons, mêmes boutons (contours et fantômes), mêmes titres que la page.
import { useRef, useState } from "react";
import { FILES_MAX, SKIP_LABEL, TOTAL_MAX_BYTES, sizeText, skippedCount, type Folder, type FolderMemo, type SkipReason } from "@/ai/folder";
import type { ChatSummary } from "@/ai/history";
import { READ_ONLY_NOTE } from "@/ai/workspace";

/** Le navigateur sait-il choisir un dossier entier (`webkitdirectory`) ? Les téléphones choisissent des fichiers. */
export function canPickFolder(): boolean {
  if (typeof document === "undefined") return false;
  if (/iPhone|iPad|iPod|Android/i.test(navigator.userAgent)) return false;
  return "webkitdirectory" in document.createElement("input");
}
const DIR_ATTRS = { webkitdirectory: "", directory: "" } as Record<string, string>;

function Head({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div className="mk-drawer-head">
      <h3 className="mk-h3">{title}</h3>
      <button type="button" className="btn btn-ghost btn-md" onClick={onClose}>Close</button>
    </div>
  );
}

export function FolderDrawer(props: {
  folder: Folder | null;
  reading: boolean;
  memo: FolderMemo | null;
  onPick: (files: FileList) => void;
  /** Le navigateur sait donner un dossier en écriture (src/ai/workspace.ts, `canWriteFolder`). */
  canWrite: boolean;
  onPickWritable: () => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const { folder, reading, memo, canWrite } = props;
  const dirInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderOk = canPickFolder();
  const pick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const fl = e.target.files;
    if (fl && fl.length > 0) props.onPick(fl);
    e.target.value = "";
  };
  const pct = folder ? Math.min(100, Math.round((folder.totalBytes / TOTAL_MAX_BYTES) * 100)) : 0;
  const left = folder ? skippedCount(folder) : 0;
  return (
    <div id="mk-folder-panel" className="mk-drawer" role="region" aria-label="Working folder" data-lenis-prevent>
      <Head title="Working folder" onClose={props.onClose} />
      <p className="mk-drawer-note">Read in your browser. It leaves it only sealed to the AI gateway's admitted key: our server relays ciphertext. Your chat history keeps its name and file list, never its text.</p>
      {!folder && memo && (
        <p className="mk-drawer-note mk-drawer-memo">This chat had “{memo.name}” attached ({memo.paths.length} file{memo.paths.length === 1 ? "" : "s"}). Its text was not kept: add it again to use it.</p>
      )}
      <p className="mk-drawer-note mk-write-note" data-folder-mode={canWrite ? "write" : "read"}>
        {folder?.writable
          ? "Sealy can read this folder and propose changes. Each change shows its diff and is written only when you click Apply."
          : canWrite
            ? "Open a folder to let Sealy edit it: every change shows its diff first and is written only when you click Apply."
            : READ_ONLY_NOTE}
      </p>
      <div className="mk-drawer-actions">
        {canWrite && (
          <button type="button" className="btn btn-line btn-md mk-pick-main" disabled={reading} onClick={props.onPickWritable} data-folder-write>
            {folder?.writable ? "Open another folder" : "Open a folder to edit"}
          </button>
        )}
        {folderOk && (
          <label className={`btn btn-md ${folder || canWrite ? "btn-line" : "btn-line mk-pick-main"}`}>
            <input ref={dirInput} type="file" multiple className="sr-only" {...DIR_ATTRS} onChange={pick} disabled={reading} />
            {canWrite ? "Or read a folder only" : folder ? "Replace the folder" : "Add a folder"}
          </label>
        )}
        <label className="btn btn-line btn-md">
          <input ref={fileInput} type="file" multiple className="sr-only" onChange={pick} disabled={reading} data-folder-files />
          {folderOk || canWrite ? "Or pick files" : folder ? "Pick other files" : "Pick files"}
        </label>
        {folder && <button type="button" className="btn btn-ghost btn-md" onClick={props.onRemove}>Remove</button>}
      </div>
      {reading && <p className="mk-drawer-note" role="status">Reading the files in your browser…</p>}
      {folder && (
        <>
          <div className="mk-meter" role="group" aria-label="Text kept">
            <p>{!folder.loose && <><strong>{folder.name}</strong> · </>}{folder.files.length} file{folder.files.length === 1 ? "" : "s"} · {sizeText(folder.totalBytes)} of {TOTAL_MAX_BYTES / 1024} KB</p>
            <div className="mk-meter-bar" aria-hidden="true"><i style={{ width: `${pct}%` }} /></div>
          </div>
          {folder.tree && folder.tree.length > 0 ? (
            <ul className="mk-files" aria-label="Files Sealy can read and edit">
              {folder.tree.map((f) => (
                <li key={f.path}><span className="mk-file-path">{f.path}</span><span className="mk-file-size">{sizeText(f.size)}</span></li>
              ))}
            </ul>
          ) : folder.files.length > 0 ? (
            <ul className="mk-files" aria-label="Files included">
              {folder.files.map((f) => (
                <li key={f.path}><span className="mk-file-path">{f.path}</span><span className="mk-file-size">{sizeText(f.size)}{f.truncated && <em> cut</em>}</span></li>
              ))}
            </ul>
          ) : (
            <p className="mk-drawer-note">No text file was kept from what you picked.</p>
          )}
          {folder.tree && <p className="mk-drawer-note">Files up to 16 KB go with each question; Sealy reads the others when it needs them.</p>}
          {!folder.tree && folder.files.some((f) => f.truncated) && <p className="mk-drawer-note">A file marked “cut” is sent up to its first 64 KB only.</p>}
          {left > 0 && (
            <p className="mk-drawer-note">Left out: {Object.entries(folder.skipped).map(([r, n]) => `${n} ${SKIP_LABEL[r as SkipReason]}`).join(" · ")}.</p>
          )}
        </>
      )}
      {!folder && !reading && <p className="mk-drawer-note">Text files only, {FILES_MAX} at most, 64 KB each and {TOTAL_MAX_BYTES / 1024} KB in all. node_modules, .git, build output, dot-folders, lockfiles and .env files are skipped.</p>}
    </div>
  );
}

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
};

export function ChatsDrawer(props: {
  chats: ChatSummary[];
  current: string | null;
  available: boolean;
  busy: boolean;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
  onDeleteAll: () => void;
  onNew: () => void;
  onClose: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  return (
    <div id="mk-chats-panel" className="mk-drawer" role="region" aria-label="Your chats" data-lenis-prevent>
      <Head title="Your chats" onClose={props.onClose} />
      <p className="mk-drawer-note">{props.available ? "Kept in this browser only, never on our servers. Each answer keeps its proof; a folder keeps its name and file list, never its text." : "This browser does not let the page keep anything: your chats are not saved."}</p>
      <div className="mk-drawer-actions">
        <button type="button" className="btn btn-line btn-md" disabled={props.busy} onClick={props.onNew}>New chat</button>
      </div>
      {props.chats.length === 0 ? (
        <p className="mk-drawer-note">No saved chat yet.</p>
      ) : (
        <ul className="mk-chats" aria-label="Saved chats">
          {props.chats.map((c) => (
            <li key={c.id} className={c.id === props.current ? "is-current" : undefined}>
              <button type="button" className="mk-chat-open" disabled={props.busy} aria-current={c.id === props.current || undefined} onClick={() => props.onOpen(c.id)}>
                <span>{c.title}</span><small>{when(c.updatedAt)}</small>
              </button>
              <button type="button" className="btn btn-ghost btn-md mk-chat-del" disabled={props.busy} aria-label={`Delete the chat “${c.title}”`} onClick={() => props.onDelete(c.id)}>Delete</button>
            </li>
          ))}
        </ul>
      )}
      {props.chats.length > 0 && (
        <div className="mk-drawer-actions">
          {confirm ? (
            <>
              <button type="button" className="btn btn-line btn-md" disabled={props.busy} onClick={() => { setConfirm(false); props.onDeleteAll(); }}>Delete {props.chats.length} chat{props.chats.length === 1 ? "" : "s"}</button>
              <button type="button" className="btn btn-ghost btn-md" onClick={() => setConfirm(false)}>Keep them</button>
            </>
          ) : (
            <button type="button" className="btn btn-ghost btn-md" disabled={props.busy} onClick={() => setConfirm(true)}>Delete all</button>
          )}
        </div>
      )}
    </div>
  );
}
