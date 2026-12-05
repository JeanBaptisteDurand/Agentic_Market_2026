// Les chapitres de la landing, d'après Oryzo (analyse § 1) : une seule eau (Water.ts), Sealy enfermé dans un cadre
// d'eau à chaque chapitre (dixième tour), le titre de partie qui arrive en flottant puis se verrouille en haut à
// gauche pendant toute la partie (.lock-title), « SCROLL TO CONTINUE » en bas.
// Structure : .stage (collante, un écran), .annex (ce qui défile ensuite : pied de page).
// Ordre : accueil, démo (DemoScene.tsx : la démo puis le schéma, une seule scène), We seal, reçus, vérifier, fin.
import { useEffect, useState } from "react";
import { CommandBand } from "@/components/CommandBand";
import { Receipts } from "@/components/Receipts";
import { Logo } from "@/components/Logo";
import { steps } from "@/lib/steps";
import { api } from "@/data/api";
import type { Reading } from "@/data/live";
import { BRAND, REPO_URL, cliCommand } from "@/lib/brand";

const go = (id: string) => (e: React.MouseEvent) => {
  e.preventDefault();
  steps.toPart(id);
};

/** Légende technique sous filet pointillé (Oryzo : « * ADOBE ILLUSTRATOR »). */
function Note({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <p className={`note calm ${className}`}>{children}</p>;
}

/** « SCROLL TO CONTINUE » avec un chevron dans un cercle pointillé (Oryzo, bas de chaque écran). */
function Continue() {
  return (
    <p className="continue" aria-hidden="true" data-front-free>
      <span className="continue-ring"><svg viewBox="0 0 12 12" width="12" height="12"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg></span>
      Scroll to continue
    </p>
  );
}

export function Welcome() {
  return (
    <section id="welcome" className="planche chapter c-welcome" data-chapter="welcome" data-stops="0" data-face="welcome" data-phase="welcome" data-swell="1.1" aria-labelledby="h1"
      data-say="Hi, I'm Sealy. Run that line and I'll set you up.">
      <div className="stage">
        <div className="seal-spot" aria-hidden="true" />
        <div className="hero">
          <h1 id="h1" className="h1 calm">
            <span className="h1-line">Install agent skills</span>
            <span className="h1-line">without trusting them</span>
          </h1>
          <div className="hero-body">
            <p className="lead calm">Each runs sealed, with no network.</p>
            <p className="body rule calm">Nothing touches your code, your files or your money unless the machine was verified and its proof made public on Hedera first.</p>
            <CommandBand className="welcome-command calm" />
          </div>
        </div>
        <Continue />
      </div>
    </section>
  );
}

export function Seal() {
  return (
    <section id="seal" className="planche chapter c-seal" data-chapter="seal" data-stops="0.42" data-face="seal" data-phase="seal" data-swell="0.5" aria-labelledby="seal-title"
      data-say="Nostrils shut. Nothing gets in or out.">
      <div className="stage">
        <h2 id="seal-title" className="lock-title calm">We seal</h2>
        <div className="seal-spot" data-bubble="top" data-bubble-narrow="below" aria-hidden="true" />
        {/* deux lignes face à face : le scanner devine (un faisceau balaie la feuille, des points d'interrogation), la
            compétence scellée ne touche rien (la même feuille enfermée, un sceau de cire tombe). Au défilement, « They
            detect. » est barré et le sceau se pose. */}
        <div className="versus">
          <div className="vs-row vs-detect">
            <svg className="vs-art" viewBox="0 0 200 200" aria-hidden="true">
              <path d="M50 24 h76 l24 24 v128 h-100 z" className="vs-sheet" />
              {[0, 1, 2, 3, 4, 5].map((i) => <line key={i} x1="66" y1={66 + i * 18} x2={i % 3 === 1 ? 116 : 134} y2={66 + i * 18} className="vs-code" />)}
              <g className="vs-q"><text x="162" y="90">?</text><text x="30" y="142">?</text></g>
              <rect x="34" y="60" width="132" height="6" className="vs-beam" />
            </svg>
            <div className="vs-text">
              <p className="vs-big calm"><span className="vs-strike-wrap">They detect.<span className="vs-strike" /></span></p>
              <p className="vs-sub calm">Scanners guess what a skill will do.</p>
            </div>
          </div>
          <div className="vs-row vs-seal">
            <svg className="vs-art" viewBox="0 0 200 200" aria-hidden="true">
              <rect x="22" y="34" width="156" height="138" className="vs-box" />
              <path d="M64 54 h56 l18 18 v84 h-74 z" className="vs-sheet vs-inside" />
              {[0, 1, 2].map((i) => <line key={i} x1="76" y1={88 + i * 18} x2={i === 1 ? 108 : 124} y2={88 + i * 18} className="vs-code" />)}
              <rect x="22" y="34" width="156" height="138" className="vs-door" />
              <g className="vs-stamp">
                <path d={wax(150, 150, 30, 25, 13)} className="vs-wax" />
                <path d="M138 150 l8 8 l15 -16" className="vs-check" />
              </g>
            </svg>
            <div className="vs-text">
              <p className="vs-big vs-big-seal calm">We seal.</p>
              <p className="vs-sub calm">{BRAND.displayName} runs it where it cannot reach anything.</p>
            </div>
          </div>
        </div>
        <Continue />
      </div>
    </section>
  );
}
/** Un sceau de cire festonné. */
function wax(cx: number, cy: number, R: number, r: number, n: number) {
  let d = "";
  for (let i = 0; i < n * 2; i++) {
    const a = (i / (n * 2)) * Math.PI * 2;
    const rr = i % 2 ? r : R;
    d += `${i ? "L" : "M"}${(cx + Math.cos(a) * rr).toFixed(1)} ${(cy + Math.sin(a) * rr).toFixed(1)} `;
  }
  return d + "Z";
}

export function Live() {
  return (
    <section id="live" className="planche chapter c-live" data-chapter="live" data-stops="0.12,0.5,0.88" data-face="live" data-phase="live" data-swell="1.2" aria-labelledby="live-title"
      data-say="Every call here has a receipt. Click one.">
      <div className="stage">
        <h2 id="live-title" className="lock-title calm">Receipts</h2>
        <div className="seal-spot" data-bubble="left" data-bubble-narrow="below" aria-hidden="true" />
        <div className="live-intro">
          <p className="ch-para calm">Every call is a receipt on Hedera: sealed skills, the private AI, the data seller. Click one to open it on HashScan.</p>
          <Note>{api.demo ? "Example data, not read from Hedera." : "Live: the newest paid calls on Hedera testnet, from each sealed machine's own books."}</Note>
        </div>
        <Receipts />
      </div>
    </section>
  );
}

export function Proof() {
  return (
    <section id="proof" className="planche chapter c-proof" data-chapter="proof" data-stops="0.45" data-face="proof" data-phase="proof" data-swell="0.7" aria-labelledby="proof-title"
      data-say="Don't take my word. Check the chain.">
      <div className="stage">
        <h2 id="proof-title" className="lock-title calm">Verify</h2>
        <div className="seal-spot" data-bubble="top" data-bubble-narrow="below" aria-hidden="true" />
        <Verify />
        <Continue />
      </div>
    </section>
  );
}

/** La vraie lecture : les machines admises maintenant sur Hedera (l'indexeur relit EnclaveRegistry), relue toutes les
 *  30 s, avec le registre sur HashScan et la page des preuves, machine par machine. Jamais un chiffre inventé. */
function Verify() {
  const [r, setR] = useState<Reading | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = () => api.reading().then((x) => { if (alive) { setR(x); setFailed(false); } }, () => { if (alive) setFailed(true); });
    void load();
    const id = window.setInterval(() => { if (!document.hidden) void load(); }, 30_000);
    return () => { alive = false; window.clearInterval(id); };
  }, []);
  const at = r ? new Date(r.updatedAt).toISOString().slice(11, 16) : null;
  return (
    <div className="verify">
      <p className="verify-kicker calm">{api.demo ? "Example reading" : "Live reading"}</p>
      <div className="verify-figure" aria-describedby="proof-unit">
        <p className="figure calm"><span className="fig-digit">{r ? r.verified : "–"}</span></p>
      </div>
      <p id="proof-unit" className="ch-para calm">
        {r === null ? (failed ? "Our indexer cannot be reached right now. Hedera still can." : "Reading the machines admitted on Hedera…")
          : `${r.verified === 1 ? "machine" : "machines"} verified now, ${r.routeC ? "their Intel proofs public on Hedera" : "checked on Hedera"}`}
      </p>
      <div className="verify-actions">
        <a className="btn btn-paper btn-lg verify-link calm" href={r?.registryUrl ?? "https://hashscan.io/testnet"} target="_blank" rel="noreferrer">
          <Logo name="hedera" x={0} y={0} w={22} h={22} standalone />
          Verify it yourself on HashScan
        </a>
        <Note>
          {r ? <>{api.demo ? "Example data, not read from Hedera" : <>EnclaveRegistry {r.registryId}, read by our indexer at {at} UTC</>}. </> : null}
          <a href="/proofs">Each machine and its proof</a>. <a href="/technology">How the check works</a>
        </Note>
      </div>
    </div>
  );
}

export function End() {
  return (
    <section id="end" className="planche chapter c-end" data-chapter="end" data-face="end" data-phase="end" data-swell="1" aria-labelledby="end-title"
      data-say="That's the tour. Run the line, or try a skill in the Market.">
      <div className="stage" aria-hidden="true">
        <div className="seal-spot" data-bubble="up" />
      </div>
      <div className="annex">
        <div className="end-water">
          <h2 id="end-title" className="ch-title end-title calm">Install it. Keep your keys.</h2>
          <CommandBand className="end-command calm" />
        </div>
        <div className="sheet end-sheet">
          <p className="wordmark" aria-hidden="true">{BRAND.displayName}</p>
          <footer className="footer">
            <nav className="footer-big" aria-label={BRAND.displayName}>
              <a href="#demo" onClick={go("demo")}>Demo</a>
              <a href="#live" onClick={go("live")}>Receipts</a>
              <a href="#proof" onClick={go("proof")}>Verify</a>
              <a href="/market">Market</a>
            </nav>
            <div className="footer-cols">
              <ul aria-label="On Hedera">
                <li><a href="/proofs">Proofs, machine by machine</a></li>
                <li><a href="/skills">Skills</a></li>
                <li><a href="/agents">Agents</a></li>
                <li><a href="/trapped">Same trapped skill, two fates</a></li>
                <li><a href="/data-seller">The data seller</a></li>
              </ul>
              <ul aria-label="Use it">
                <li><a href="/technology">How it works: the technology</a></li>
                <li><a href="/inference">Private AI for your agent</a></li>
                <li><a href="/templates">Agent templates</a></li>
                <li><a href="/measurement">The measurement</a></li>
                <li><a href={REPO_URL} target="_blank" rel="noreferrer">Docs: the repository</a></li>
                <li><a href="#welcome" onClick={go("welcome")}>Install: <code>{cliCommand("init")}</code></a></li>
              </ul>
              <ul>
                <li><a href="https://hashscan.io/testnet" target="_blank" rel="noreferrer">HashScan, Hedera testnet</a></li>
                <li>Type: Archivo, Commit Mono (OFL)</li>
                <li>Built with GSAP, Lenis, Motion, three</li>
                <li><a href="#welcome" onClick={go("welcome")}>Back to top</a></li>
              </ul>
            </div>
            <p className="legal">{BRAND.displayName} runs on Hedera testnet only. Sealy is its mascot. ETHGlobal Agentic Markets, 2026.</p>
          </footer>
        </div>
      </div>
    </section>
  );
}
