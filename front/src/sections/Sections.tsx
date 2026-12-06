// Les chapitres de la landing, d'après Oryzo (analyse § 1) : une seule eau (Water.ts), Sealy enfermé dans un cadre
// d'eau à chaque chapitre (dixième tour), le titre de partie qui arrive en flottant puis se verrouille en haut à
// gauche pendant toute la partie (.lock-title), « SCROLL TO CONTINUE » en bas.
// Structure : .stage (collante, un écran), .annex (ce qui défile ensuite : pied de page).
// Ordre : accueil, démo (DemoScene.tsx : la démo puis le schéma, une seule scène), Built for Hedera, les trois
// arguments (Args.tsx : l'IA privée, vos règles, le marché ouvert), reçus, vérifier, fin. « We seal » est retiré
// (2026-12-05 : il répétait la démo).
import { useEffect, useState } from "react";
import { CommandBand } from "@/components/CommandBand";
import { Receipts } from "@/components/Receipts";
import { Logo } from "@/components/Logo";
import { Continue } from "@/sections/Continue";
import { steps } from "@/lib/steps";
import { lenis } from "@/lib/clock";
import { prefersReduced } from "@/lib/utils";
import { BackToTop, goToTop } from "@/components/BackToTop";
import { api } from "@/data/api";
import type { Reading } from "@/data/live";
import { BRAND, REPO_URL, oneShotCommand } from "@/lib/brand";

const go = (id: string) => (e: React.MouseEvent) => {
  e.preventDefault();
  steps.toPart(id);
};

/** « Back to the top » (6/12) : le focus passe au titre de l'accueil, la page y remonte d'un pas (doux), d'un coup en
 *  mouvement réduit. */
const toTop = () => goToTop({
  stepsEnabled: steps.enabled,
  toPart: (part) => steps.toPart(part),
  scrollTop: (smooth) => { if (smooth && lenis) lenis.scrollTo(0, { duration: 0.8, force: true }); else window.scrollTo(0, 0); },
  reduced: prefersReduced(),
  focusTarget: document.getElementById("h1"),
});

/** Légende technique sous filet pointillé (Oryzo : « * ADOBE ILLUSTRATOR »). */
function Note({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <p className={`note calm ${className}`}>{children}</p>;
}


export function Welcome() {
  return (
    <section id="welcome" className="planche chapter c-welcome" data-chapter="welcome" data-stops="0" data-face="welcome" data-phase="welcome" data-swell="1.1" aria-labelledby="h1"
      data-say="Hi, I'm Sealy. Run that line: your coding agent gets a private AI.">
      <div className="stage">
        <div className="seal-spot" aria-hidden="true" />
        <div className="hero">
          <h1 id="h1" className="h1 calm" tabIndex={-1}>
            <span className="h1-line">Private AI in</span>
            <span className="h1-line">Claude Code</span>
          </h1>
          <div className="hero-body">
            <p className="lead calm">Or in OpenCode. One line, one click: every prompt is sealed on your machine for an AI machine admitted on Hedera: a model nobody can read, not even our servers.</p>
            <p className="body rule calm">Then agent skills that run sealed, with no network: nothing touches your code, your files or your money unless the machine was verified and its proof made public on Hedera first.</p>
            <CommandBand className="welcome-command calm" />
          </div>
        </div>
        <Continue />
      </div>
    </section>
  );
}

export function Live() {
  return (
    <section id="live" className="planche chapter c-live" data-chapter="live" data-stops="0,1" data-face="live" data-phase="live" data-swell="1.2" aria-labelledby="live-title"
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
        <p className="figure calm"><span className="fig-digit">{r ? r.verified : "?"}</span></p>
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
    <section id="end" className="planche chapter c-end" data-chapter="end" data-face="end" data-phase="end" data-swell="1" aria-labelledby="end-title" data-flow="keep"
      data-say="That's the tour. Run the line, or try a skill in the Chat.">
      <div className="stage" aria-hidden="true">
        <div className="seal-spot" data-bubble="up" />
      </div>
      <div className="annex">
        {/* 6/12 (F1) : la page s'arrête une fois sur le titre et la commande entiers, sous la navigation, puis au pied de page */}
        <div className="end-water" data-stop-keep>
          <h2 id="end-title" className="ch-title end-title calm"><span className="end-line">Install it.</span> <span className="end-line">Keep your keys.</span></h2>
          <CommandBand className="end-command calm" shortNote />
        </div>
        <div className="sheet end-sheet">
          <p className="wordmark" aria-hidden="true">{BRAND.displayName}</p>
          <footer className="footer">
            <nav className="footer-big" aria-label={BRAND.displayName}>
              <a href="#demo" onClick={go("demo")}>Demo</a>
              <a href="#live" onClick={go("live")}>Receipts</a>
              <a href="#proof" onClick={go("proof")}>Verify</a>
              <a href="/chat">Chat</a>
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
                {/* the one-line installer, as everywhere else (site-5, 6/12: it showed the CLI's "node … init" from a clone) */}
                <li><a href="#welcome" onClick={go("welcome")}>Install: <code>{oneShotCommand("opencode")}</code></a></li>
              </ul>
              {/* 6/12 : le bouton remplit la place vide sous « Verify » */}
              <div className="footer-top"><BackToTop onClick={toTop} /></div>
              <ul>
                <li><a href="https://hashscan.io/testnet" target="_blank" rel="noreferrer">HashScan, Hedera testnet</a></li>
                <li>Type: Archivo, Commit Mono (OFL)</li>
                <li>Built with GSAP, Lenis, Motion, three</li>
              </ul>
            </div>
            <p className="legal">{BRAND.displayName} runs on Hedera testnet only. Sealy is its mascot. ETHGlobal Agentic Markets, 2026.</p>
          </footer>
        </div>
      </div>
    </section>
  );
}
