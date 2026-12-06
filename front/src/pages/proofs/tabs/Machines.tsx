// Onglet « Machines on Hedera » (/proofs) : les machines admises par EnclaveRegistry, lues par l'indexeur, et la
// vérification par soi-même (isAdmitted posé au contrat depuis ce navigateur, la même question en curl, HashScan,
// l'image, la preuve brute d'Intel). Porté de web/src/pages/Proofs.tsx, au dessin de Florent.
import { useState } from "react";
import type { TabProps } from "../types";
import type { Machine, Machines as MachinesData, SkillImage } from "../read";
import { askRegistry, curlFor, roleName } from "../read";
import { skillVersionOf, useSkillImages } from "../skillVersions";
import { loadMachines } from "../machines";
import { CodeBlock, Ext, Facts, Gate, Hash, Panel, When, usePolled } from "../kit";
import { DEMO } from "@/data/api";

const hashscan = (kind: "account" | "topic", id: string) => `https://hashscan.io/testnet/${kind}/${id}`;
const STATUS: Record<Machine["status"], { label: string; tone: "proof" | "soft" | "threat" }> = {
  verified: { label: "Verified now", tone: "proof" },
  expired: { label: "Admission expired", tone: "soft" },
  revoked: { label: "Revoked", tone: "threat" },
  "image-withdrawn": { label: "Image withdrawn", tone: "threat" },
};
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export default function Machines(_props: TabProps) {
  const polled = usePolled(loadMachines, "machines");
  const images = useSkillImages(polled.data?.machines ?? null);
  return (
    <div className="pf-stack">
      <Gate polled={polled} what="the machines">{(data) => <MachinesView data={data} images={images} />}</Gate>
      <VerifySteps data={polled.data} />
    </div>
  );
}

export function MachinesView({ data, images = null }: { data: MachinesData; images?: Map<string, SkillImage> | null }) {
  const verified = data.machines.filter((m) => m.verified);
  const past = data.machines.filter((m) => !m.verified);
  const routeC = data.routes.C > 0 && data.routes.A === 0;
  return (
    <>
      <div className="pf-figure" data-front-free>
        <p className="pf-big"><span className="pf-big-n">{data.verifiedCount}</span> {data.verifiedCount === 1 ? "machine verified" : "machines verified"} on Hedera{routeC ? ", proofs public on HCS" : ""}</p>
        <p className="pf-lead">
          Each machine proved to Intel what it runs, and <Ext href={data.registry.link}>EnclaveRegistry</Ext> admitted its key for one role, for 8 days. Our bridge sends
          nothing, and pays nothing, to a machine that is not admitted now. {DEMO ? "Example data, not read from Hedera." : <>Read <When iso={data.updatedAt} relativeOnly />.</>}
        </p>
      </div>
      <Panel title={plural(verified.length, "machine verified now", "machines verified now")} id="pf-machines-now">
        {verified.length === 0 ? <p className="pf-note">No machine is admitted right now.</p> : (
          <ul className="pf-list">{verified.map((m) => <MachineCard key={`${m.address}-${m.role}`} m={m} version={skillVersionOf(m, images)} />)}</ul>
        )}
      </Panel>
      {past.length > 0 && (
        <Panel title="No longer verified" id="pf-machines-past">
          <details className="pf-details">
            <summary>{plural(past.length, "earlier admission", "earlier admissions")} (expired, revoked or withdrawn)</summary>
            <ul className="pf-list">{past.map((m) => <MachineCard key={`${m.address}-${m.role}`} m={m} version={skillVersionOf(m, images)} />)}</ul>
          </details>
        </Panel>
      )}
    </>
  );
}

function MachineCard({ m, version }: { m: Machine; version: SkillImage | null }) {
  const s = STATUS[m.status];
  return (
    <li className={`pf-card pf-card-${s.tone}`}>
      <div className="pf-card-top" data-front-free>
        <h3 className="pf-name">{roleName(m.role)}{version ? <> <span className="pf-num">{version.version}</span></> : null}</h3>
        <span className={`pf-chip pf-chip-${s.tone}`}>{s.label}</span>
      </div>
      <p className="pf-desc">{m.route === "A" ? "Intel's quote verified by the contract (route A)." : "Intel's quote verified by our verifier, raw proof on HCS (route C)."}</p>
      <Facts
        items={[
          ["Role", <code>{m.role}</code>],
          version ? ["Skill version", <><span className="pf-num">{version.version}</span>, {version.latest ? "the version SkillRegistry lists now" : "an earlier version"}: its image fingerprint is the one SkillRegistry holds for {version.version}.</>] : null,
          ["Machine key", <Hash value={m.address} />],
          ["Account", m.account ? <Ext href={hashscan("account", m.account)}>{m.account}</Ext> : <span className="pf-soft">not created yet</span>],
          ["Admitted", <><When iso={m.admittedAt} /> <Ext href={m.admissionLink}>on HashScan</Ext></>],
          ["Admission ends", <When iso={m.expiresAt} />],
          ["System image", m.systemImage ? <code>{m.systemImage}</code> : <span className="pf-soft">not published with a proof on HCS</span>],
          ["Compose hash", m.composeHash ? <Hash value={m.composeHash} /> : <span className="pf-soft">unknown</span>],
          ["Image fingerprint", <Hash value={m.imageId} />],
          m.proof ? ["Raw proof on HCS", <><Ext href={m.proof.link}>message {m.proof.sequence}</Ext> of <Ext href={hashscan("topic", m.proof.topic)}>{m.proof.topic}</Ext></>] : null,
          m.erc8004 ? ["ERC-8004 verdict", <>Agent {m.erc8004.agentId}{m.erc8004Tag ? <>, tag <code>{m.erc8004Tag}</code></> : null}, written by the contract. <Ext href={m.erc8004.link}>On HashScan</Ext></>] : null,
          m.ledgerTopic ? ["Its books", <Ext href={hashscan("topic", m.ledgerTopic)}>{m.ledgerTopic}</Ext>] : null,
          m.hbarBalance ? ["HBAR for fees", <span className="pf-num">{m.hbarBalance} HBAR</span>] : null,
          m.admissions > 1 ? ["Admissions", <span className="pf-num">{m.admissions} (renewed)</span>] : null,
        ]}
      />
    </li>
  );
}

type Check = { state: "idle" } | { state: "asking" } | { state: "done"; admitted: boolean; relay: string } | { state: "failed" };

/** Quatre vérifications, de la plus rapide à la plus complète ; la première pose la question au contrat d'ici. */
function VerifySteps({ data }: { data: MachinesData | null }) {
  const machines = data?.machines ?? [];
  const [choice, setChoice] = useState(0);
  const [check, setCheck] = useState<Check>({ state: "idle" });
  const m = machines[Math.min(choice, Math.max(0, machines.length - 1))];
  const ask = async () => {
    if (!data || !m) return;
    setCheck({ state: "asking" });
    try {
      const r = await askRegistry(data.registry.address, m.address, m.role);
      setCheck({ state: "done", ...r });
    } catch {
      setCheck({ state: "failed" });
    }
  };
  return (
    <Panel title="Verify it yourself" id="pf-verify">
      <p className="pf-lead">You do not have to trust this page or our indexer. Four checks, from the quickest to the most thorough:</p>
      <ol className="pf-steps">
        <li>
          <p className="pf-step-h">Ask the contract, from this browser.</p>
          <p className="pf-desc">Your browser calls <code>isAdmitted(key, role)</code> on EnclaveRegistry through Hedera's public JSON-RPC relay, without our servers.</p>
          {data && m ? (
            <>
              <div className="pf-ask" data-front-free>
                <label className="sr-only" htmlFor="pf-verify-machine">Machine</label>
                <select id="pf-verify-machine" className="pf-select" value={choice} onChange={(e) => { setChoice(Number(e.target.value)); setCheck({ state: "idle" }); }}>
                  {machines.map((x, i) => <option key={`${x.address}-${x.role}`} value={i}>{roleName(x.role)} ({x.address.slice(0, 8)}…)</option>)}
                </select>
                <button type="button" className="btn btn-line btn-md" onClick={() => void ask()} disabled={check.state === "asking" || DEMO} aria-busy={check.state === "asking" || undefined}>
                  {check.state === "asking" ? "Asking Hedera" : "Ask EnclaveRegistry"}
                </button>
              </div>
              <p className="pf-answer" role="status">
                {DEMO ? <span className="pf-soft">Example data: show the live data (?demo=0) to ask the real contract.</span>
                  : check.state === "done" ? (check.admitted
                    ? <span className="pf-chip pf-chip-proof">Admitted now: the contract answered true ({check.relay})</span>
                    : <span className="pf-chip pf-chip-threat">Not admitted: the contract answered false ({check.relay})</span>)
                  : check.state === "failed" ? <span className="pf-threat">The public relays did not answer. Try the command below from a terminal.</span> : null}
              </p>
              <p className="pf-desc">The same call from a terminal (the answer ends in 1 for true):</p>
              <CodeBlock text={curlFor(data.registry.address, m.address, m.role)} name="The same call with curl" copyLabel="Copy the command" />
            </>
          ) : <p className="pf-soft">Available as soon as a machine is admitted.</p>}
        </li>
        <li>
          <p className="pf-step-h">Read the admission on HashScan.</p>
          <p className="pf-desc">Each machine above links to the transaction that admitted it: its <code>EnclaveAdmitted</code> event names the key, the role, the image fingerprint and the end of the admission.</p>
        </li>
        <li>
          <p className="pf-step-h">Compare the image with the code.</p>
          <p className="pf-desc">
            The compose hash is the sha256 of the exact app-compose each machine runs, which it serves at <code>/attestation</code>: a production dstack image, no SSH container, logs kept
            inside. Phala writes that app-compose around our docker compose file: rebuild the docker compose file from our repository and compare it with the one inside.
          </p>
        </li>
        <li>
          <p className="pf-step-h">Replay Intel's proof.</p>
          <p className="pf-desc">
            The raw TDX quote of each machine is on our <code>machines</code> topic on HCS
            {data?.machinesTopic ? <> (<Ext href={hashscan("topic", data.machinesTopic)}>{data.machinesTopic}</Ext>)</> : null}: anyone can verify it again with Intel's collateral, and
            check that its report data binds the machine key and the role.
          </p>
        </li>
      </ol>
    </Panel>
  );
}
