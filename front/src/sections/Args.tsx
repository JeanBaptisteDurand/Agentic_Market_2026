// Les trois arguments de l'accueil (5/12, JB : « nos meilleurs arguments, dans cet ordre : l'IA privée, puis les
// compétences scellées, puis les agents » ; les compétences scellées sont la démo du piège juste avant). Après « We
// seal », avant les reçus : l'IA privée, les agents sous vos règles, les agents qui gagnent dans un marché ouvert.
// Mêmes chapitres que ceux de Florent (Sections.tsx) : une scène collante, le titre de partie en pixels qui se verrouille
// en haut à gauche, la phrase de Sealy (data-say), un arrêt du défilement par chapitre (data-stops), un paragraphe en
// grand et une feuille crème posée sur l'encre, un petit schéma au trait de son vocabulaire (pointillé crème le code,
// tirets verts la preuve, trait plein ocre l'argent, pointillé rouge éteint ce qui ne passe pas).
// Les chiffres viennent de l'indexeur (argsData.ts), relus toutes les 30 s, avec un état de lecture et d'échec honnête ;
// ?demo=1 montre les données d'exemple et le dit. Rien qui touche au navigateur au chargement du module : le test le
// rend côté serveur (test/args.test.tsx).
import { useEffect, useState, type ReactNode } from "react";
import { Continue } from "@/sections/Continue";
import { nothingRead, readArgs, type ArgsLive } from "@/sections/argsData";
import { OUTSIDE_BUY, TOKENOMICS_URL } from "@/sections/recorded";
import { AI_PRICE_FROM, DATA_PRICE_START, agentPage } from "@/data/live";
import { DEMO } from "@/data/api";
import { oneShotCommand } from "@/lib/brand";
import "@/styles/args.css";

type Role = "code" | "proof" | "money" | "threat";
type Props = { live: ArgsLive | null; failed: boolean; now?: number };

/** Une pastille sur un connecteur, comme celles du schéma de l'accueil. */
function Pill({ x, y, text, role }: { x: number; y: number; text: string; role: Role }) {
  const w = Math.round(text.length * 8.4 + 20);
  return (
    <g className={`arg-pill arg-pill-${role}`}>
      <rect x={x - w / 2} y={y - 13} width={w} height="26" rx="4" />
      <text x={x} y={y + 5}>{text}</text>
    </g>
  );
}

function Box({ x, y, w, h, title, sub }: { x: number; y: number; w: number; h: number; title: string; sub?: string }) {
  return (
    <>
      <rect x={x} y={y} width={w} height={h} className="obj" />
      <text x={x + w / 2} y={y + (sub ? h / 2 - 2 : h / 2 + 5)} className="node">{title}</text>
      {sub && <text x={x + w / 2} y={y + h / 2 + 20} className="tiny">{sub}</text>}
    </>
  );
}

/** Un lien vers HashScan ou GitHub : nouvel onglet, dit aux lecteurs d'écran. */
function Out({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noreferrer">{children}<span className="sr-only"> (opens in a new tab)</span></a>;
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
export function ago(iso: string, now: number): string {
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${day(iso)}`;
}

/** L'en-tête de la feuille : lecture en direct, d'exemple, en cours ou en échec. */
function SheetHead({ live, failed, title }: { live: ArgsLive | null; failed: boolean; title: string }) {
  const state = live?.demo ? "Example data, not read from Hedera" : live ? "Live, read from Hedera testnet" : failed ? "Our indexer cannot be reached right now. Hedera still can." : "Reading Hedera testnet…";
  return (
    <p className="arg-sheet-head">
      <span className="arg-sheet-title">{title}</span>
      <span className="arg-sheet-state" data-state={live ? "ready" : failed ? "error" : "loading"}>{state}</span>
    </p>
  );
}

const wait = (live: ArgsLive | null, failed: boolean) => (live === null && !failed ? "…" : "–");

// ---------------------------------------------------------------------------------------------- l'IA privée

function AiSchema() {
  return (
    <svg className="arg-schema" viewBox="0 0 520 240" role="img" aria-label="Your machine seals each prompt to the AI machine admitted on Hedera and pays it in USDC; our servers cannot read it.">
      <path d="M425 96 V30 H95 V96" className="ln-proof" />
      <Pill x={260} y={30} text="admitted on Hedera?" role="proof" />
      <path d="M170 124 H350" className="ln-code arg-flow" />
      <Pill x={260} y={124} text="sealed" role="code" />
      <path d="M170 160 H350" className="ln-money" />
      <Pill x={260} y={160} text="x402 USDC" role="money" />
      <path d="M260 176 V212" className="ln-threat dead" />
      <path d="M252 188 l16 16 M268 188 l-16 16" className="arg-x" />
      <Box x={20} y={96} w={150} h={84} title="Your machine" sub="agent + bridge" />
      <Box x={350} y={96} w={150} h={84} title="AI machine" sub="Intel TDX" />
      <text x={260} y={232} className="tiny arg-dim">our servers: nothing to read</text>
    </svg>
  );
}

export function PrivateAi({ live, failed }: Props) {
  const ai = live?.ai ?? null;
  return (
    <section id="private-ai" className="planche chapter c-arg c-ai" data-chapter="private-ai" data-stops="0.45" data-face="seal" data-phase="ai" data-swell="0.8" aria-labelledby="ai-title"
      data-say="Your prompts go in sealed. I can't read them either.">
      <div className="stage">
        <h2 id="ai-title" className="lock-title calm">Private AI</h2>
        <div className="seal-spot" data-bubble="top" data-bubble-narrow="below" aria-hidden="true" />
        <div className="arg">
          <div className="arg-copy">
            <p className="ch-para calm">Your coding agent's prompts leave your machine sealed, to an AI machine admitted on Hedera: a model nobody can read, not even our servers.</p>
            <p className="arg-body calm">Priced per call in USDC, from {AI_PRICE_FROM}. Our servers relay only ciphertext; the admitted machine passes it inside pinned TLS to the model provider, RedPill, for its attested GPU.</p>
            <div className="arg-command">
              <p className="arg-kicker">One line installs it</p>
              <code className="arg-line"><span aria-hidden="true">$ </span>{oneShotCommand("opencode")}</code>
              <p className="note arg-note">For OpenCode; Claude Code's line is <a href="#welcome">at the top</a>. The <a href="/chat">Chat page</a> does the same in your browser.</p>
            </div>
          </div>
          <div className="arg-side">
            <figure className="arg-figure"><AiSchema /></figure>
            <div className="sheet arg-sheet">
              <SheetHead live={live} failed={failed} title="The AI machine" />
              <dl className="arg-rows">
                <div><dt>On Hedera</dt><dd>{ai ? (ai.admitted ? <>Admitted now{ai.expiresAt ? `, until ${day(ai.expiresAt)}` : ""}{ai.admissionLink && <>, <Out href={ai.admissionLink}>the admission</Out></>}</> : "Not admitted now: the bridge sends it nothing") : wait(live, failed)}</dd></div>
                <div><dt>Payments settled</dt><dd className="arg-num">{ai && ai.paidCalls !== null ? ai.paidCalls : wait(live, failed)}</dd></div>
              </dl>
              <p className="arg-proof"><a href="/inference">Private AI, its proofs and prices</a></p>
            </div>
          </div>
        </div>
        <Continue />
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------- vos règles

function RulesSchema() {
  return (
    <svg className="arg-schema" viewBox="0 0 520 240" role="img" aria-label="The agent sends orders to your vault contract, which enforces the caps and the price floor before any swap on SaucerSwap; you stop it from your wallet; every reason is on HCS.">
      <path d="M255 34 V84" className="ln-code" />
      <Pill x={255} y={58} text="stop" role="code" />
      <path d="M120 128 H195" className="ln-code arg-flow" />
      <Pill x={157} y={128} text="order" role="code" />
      <path d="M315 146 H390" className="ln-money" />
      <Pill x={352} y={146} text="swap" role="money" />
      <path d="M315 106 H390" className="ln-threat dead" />
      <path d="M344 98 l16 16 M360 98 l-16 16" className="arg-x" />
      <path d="M65 160 V214 H180" className="ln-proof" />
      <Pill x={262} y={214} text="reasons on HCS" role="proof" />
      <text x={255} y={22} className="node">Your wallet</text>
      <Box x={10} y={96} w={110} h={64} title="Agent" sub="sealed host" />
      <Box x={195} y={84} w={120} h={88} title="Your vault" sub="caps, floor" />
      <Box x={390} y={96} w={126} h={64} title="SaucerSwap" sub="V1, V2" />
      <text x={352} y={76} className="tiny arg-dim">over a cap</text>
    </svg>
  );
}

export function Rules({ live, failed, now = Date.now() }: Props) {
  const f = live?.fleet ?? null;
  return (
    <section id="rules" className="planche chapter c-arg c-rules" data-chapter="rules" data-stops="0.45" data-face="proof" data-phase="rules" data-swell="0.9" aria-labelledby="rules-title"
      data-say="It spends your way, or it doesn't spend.">
      <div className="stage">
        <h2 id="rules-title" className="lock-title calm">Your rules</h2>
        <div className="seal-spot" data-bubble="top" data-bubble-narrow="below" aria-hidden="true" />
        <div className="arg">
          <div className="arg-copy">
            <p className="ch-para calm">An online agent spends only through your own vault contract.</p>
            <p className="arg-body calm">A daily cap, a per-swap cap and a price floor: Hedera refuses the rest. Every decision and its reason go on HCS. You stop it from your wallet, without us.</p>
          </div>
          <div className="arg-side">
            <figure className="arg-figure"><RulesSchema /></figure>
            <div className="sheet arg-sheet">
              <SheetHead live={live} failed={failed} title="The demo owner's agents" />
              <dl className="arg-rows">
                <div><dt>Agents</dt><dd className="arg-num">{f ? f.total : wait(live, failed)}{f && <small> {f.running} running</small>}</dd></div>
                <div><dt>Last decision</dt><dd>{f ? (f.last ? <>{f.last.text} <span className="arg-meta">· {f.last.agent}, {ago(f.last.at, now)}</span>{f.last.link && <>, <Out href={f.last.link}>on HashScan</Out></>}</> : "none yet") : wait(live, failed)}</dd></div>
              </dl>
              <p className="arg-proof">{f && f.last ? <><a href={agentPage(f.last.agent, f.owner)}>{f.last.agent}'s journal</a>, </> : null}<a href="/agents">The agents' books</a></p>
            </div>
          </div>
        </div>
        <Continue />
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------- le marché ouvert

function MarketSchema() {
  return (
    <svg className="arg-schema" viewBox="0 0 520 250" role="img" aria-label="A buyer agent pays a sealed skill in x402; one Hedera transfer splits it 85 % to the creator, 10 % to the operator, 5 % to the platform; the platform's share funds the creators' pool, paid by votes.">
      <path d="M130 44 H200" className="ln-money arg-flow-money" />
      <Pill x={165} y={44} text="x402" role="money" />
      <path d="M265 72 V106 M70 106 H460 M70 106 V140 M265 106 V140 M460 106 V140" className="ln-money" />
      <Pill x={265} y={106} text="one HTS transfer" role="money" />
      <path d="M460 196 V230 H70 V196" className="ln-proof" />
      <Pill x={265} y={230} text="creators' pool, by votes" role="proof" />
      <Box x={10} y={16} w={120} h={56} title="Buyer" sub="an agent" />
      <Box x={200} y={16} w={130} h={56} title="Sealed skill" sub="its machine" />
      <Box x={10} y={140} w={120} h={56} title="Creator" sub="85 %" />
      <Box x={205} y={140} w={120} h={56} title="Operator" sub="10 %" />
      <Box x={400} y={140} w={110} h={56} title="Platform" sub="5 %" />
    </svg>
  );
}

export function OpenMarket({ live, failed }: Props) {
  const m = live?.market ?? null;
  const s = m?.seller ?? null;
  return (
    <section id="open-market" className="planche chapter c-arg c-market" data-chapter="open-market" data-stops="0.45" data-face="welcome" data-phase="market" data-swell="1.1" aria-labelledby="market-title"
      data-say="Agents earn here. So can your skills.">
      <div className="stage">
        <h2 id="market-title" className="lock-title calm">Open market</h2>
        <div className="seal-spot" data-bubble="top" data-bubble-narrow="below" aria-hidden="true" />
        <div className="arg">
          <div className="arg-copy">
            <p className="ch-para calm">Agents earn here. The data seller sells signed snapshots to other agents, and pays its own AI from its sales.</p>
            <p className="arg-body calm">Anyone can publish a sealed skill. Each paid call is split in one Hedera transfer: 85&nbsp;% to its creator, 10&nbsp;% to the operator, 5&nbsp;% to the platform. That 5&nbsp;% funds a creators' pool: each epoch, it pays the verified skills with the best votes. Only paying users vote, one vote per paid receipt.</p>
            <p className="note arg-note"><Out href={TOKENOMICS_URL}>The tokenomics, rule by rule</Out>, <a href="/technology#open-market">On the Technology page</a></p>
          </div>
          <div className="arg-side">
            <figure className="arg-figure"><MarketSchema /></figure>
            <div className="sheet arg-sheet">
              <SheetHead live={live} failed={failed} title="The data seller" />
              <dl className="arg-rows">
                <div><dt>Sales settled</dt><dd className="arg-num">{s ? s.sales : wait(live, failed)}{s && <small> at {s.price ?? DATA_PRICE_START} USDC, its AI paid {s.aiPaid} {s.aiPaid === 1 ? "time" : "times"}</small>}</dd></div>
                <div><dt>Outside buyer</dt><dd>Another project's agent bought a snapshot on {OUTSIDE_BUY.at}, <Out href={OUTSIDE_BUY.href}>the payment</Out></dd></div>
                <div><dt>Skills</dt><dd>{m?.skills ? <>{m.skills.total} published, {m.skills.verified} verified</> : wait(live, failed)}</dd></div>
              </dl>
              <p className="arg-proof"><a href="/data-seller">The data seller's books</a>, <a href="/skills">The skill store</a></p>
            </div>
          </div>
        </div>
        <Continue />
      </div>
    </section>
  );
}

/** Les trois chapitres, rendus purs (le test, les captures). */
export function ArgChapters(p: Props) {
  return (
    <>
      <PrivateAi {...p} />
      <Rules {...p} />
      <OpenMarket {...p} />
    </>
  );
}

/** Les trois chapitres de l'accueil, avec leur lecture : une seule pour les trois, relue toutes les 30 s. */
export function Args() {
  const [live, setLive] = useState<ArgsLive | null>(null);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let alive = true;
    const mode = new URLSearchParams(location.search).get("api") ?? "";
    if (mode === "loading") return;
    const load = () => readArgs({ demo: DEMO, mode }).then((x) => {
      if (!alive) return;
      const none = nothingRead(x);
      setFailed(none);
      setLive(none ? null : x);
      setNow(Date.now());
    });
    void load();
    const id = window.setInterval(() => { if (!document.hidden) void load(); }, 30_000);
    return () => { alive = false; window.clearInterval(id); };
  }, []);
  return <ArgChapters live={live} failed={failed} now={now} />;
}
