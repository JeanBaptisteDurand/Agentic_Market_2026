// Le corps de la page Technologie : ce qu'un juge lit en deux minutes, chaque phrase avec sa preuve. Le texte suit le
// README (« The pieces », « Live on Hedera testnet ») et docs/limits.md : rien qui ne soit vrai et prouvé aujourd'hui.
// Les chiffres et les identifiants viennent de l'indexeur (src/data/tech.ts), jamais écrits en dur ici. Le dessin
// reprend le vocabulaire du schéma de l'accueil (DemoScene.tsx) : trait pointillé crème pour le code, tirets verts
// pour la preuve, trait plein ocre pour l'argent, pointillé rouge éteint pour ce qui ne sort pas.
// Aucun accès au navigateur au chargement du module : le test le rend côté serveur (test/technology.test.tsx).
import type { ReactNode } from "react";
import { BRAND, REPO_URL } from "@/lib/brand";
import type { Link, TechLive } from "@/data/tech";
import { HederaAgents } from "@/components/tech/HederaAgents";
import { Tokenomics } from "@/components/tech/Tokenomics";

type Role = "code" | "proof" | "money" | "threat";

/** Un lien de preuve : une page de l'explorateur (même domaine) ou HashScan (nouvel onglet). */
function Proof({ href, children }: { href: string; children: ReactNode }) {
  const out = /^https:\/\//.test(href);
  return <a className="tk-proof" href={href} {...(out ? { target: "_blank", rel: "noreferrer" } : {})}>{children}{out && <span className="sr-only"> (opens HashScan or GitHub)</span>}</a>;
}

function Pill({ x, y, text, role }: { x: number; y: number; text: string; role: Role }) {
  const w = Math.round(text.length * 8.6 + 20);
  return (
    <g className={`tk-pill tk-pill-${role}`}>
      <rect x={x - w / 2} y={y - 13} width={w} height="26" rx="4" />
      <text x={x} y={y + 5}>{text}</text>
    </g>
  );
}

/** Un appel, de bout en bout : la vérification sur Hedera, la demande scellée, le paiement, le reçu et les livres. */
function Schema() {
  return (
    <figure className="tk-figure" aria-labelledby="tk-fig-cap">
      <svg className="tk-schema tk-wide" viewBox="0 0 1000 330" role="img" aria-labelledby="tk-fig-cap">
        <path d="M885 130 V58 H120 V130" className="ln-proof" />
        <Pill x={500} y={58} text="1 · admitted on Hedera?" role="proof" />
        <path d="M220 160 H390" className="ln-code" />
        <Pill x={305} y={136} text="2 · sealed" role="code" />
        <path d="M220 200 H390" className="ln-money" />
        <Pill x={305} y={226} text="3 · x402 USDC" role="money" />
        <path d="M630 185 H790" className="ln-proof" />
        <Pill x={710} y={160} text="4 · receipt" role="proof" />
        <path d="M510 236 V300" className="ln-threat dead" />
        <path d="M502 284 l16 16 M518 284 l-16 16" className="tk-x" />

        <rect x="20" y="130" width="200" height="90" className="obj" />
        <text x="120" y="170" className="node">Your agent</text>
        <text x="120" y="196" className="tiny">Claude Code, OpenCode</text>

        <rect x="390" y="104" width="240" height="140" className="obj" />
        <text x="510" y="134" className="node">Sealed machine</text>
        <text x="510" y="156" className="tiny">Intel TDX at Phala</text>
        <rect x="404" y="176" width="212" height="52" className="obj-dash" />
        <text x="510" y="207" className="tiny">worker, no network</text>

        <rect x="790" y="130" width="190" height="90" className="obj" />
        <text x="885" y="170" className="node">Hedera</text>
        <text x="885" y="196" className="tiny">registry, HCS books</text>
        <text x="540" y="318" className="tiny start tk-dim">nothing leaves</text>
      </svg>
      <svg className="tk-schema tk-tall" viewBox="0 0 360 600" role="img" aria-labelledby="tk-fig-cap">
        <path d="M290 500 H340 V60 H290" className="ln-proof" />
        <Pill x={250} y={20} text="1 · admitted on Hedera?" role="proof" />
        <path d="M150 105 V220" className="ln-code" />
        <Pill x={92} y={160} text="2 · sealed" role="code" />
        <path d="M210 105 V220" className="ln-money" />
        <Pill x={262} y={160} text="3 · x402 USDC" role="money" />
        <path d="M180 370 V460" className="ln-proof" />
        <Pill x={180} y={414} text="4 · receipt" role="proof" />

        <rect x="70" y="40" width="220" height="64" className="obj" />
        <text x="180" y="68" className="node">Your agent</text>
        <text x="180" y="90" className="tiny">Claude Code, OpenCode</text>

        <rect x="50" y="220" width="260" height="150" className="obj" />
        <text x="180" y="250" className="node">Sealed machine</text>
        <text x="180" y="272" className="tiny">Intel TDX at Phala</text>
        <rect x="68" y="292" width="224" height="52" className="obj-dash" />
        <text x="180" y="323" className="tiny">worker, no network</text>
        <path d="M68 318 H20" className="ln-threat dead" />
        <path d="M14 310 l16 16 M30 310 l-16 16" className="tk-x" />

        <rect x="70" y="460" width="220" height="80" className="obj" />
        <text x="180" y="494" className="node">Hedera</text>
        <text x="180" y="518" className="tiny">registry, HCS books</text>
      </svg>
      <figcaption id="tk-fig-cap" className="note tk-cap">
        One call: (1) your agent reads the machine's admission on Hedera; (2) it seals the request to that admitted key;
        (3) it pays in USDC over x402; (4) the machine signs a receipt and writes the call in its books on Hedera. The
        worker that runs the skill has no network: nothing leaves.
      </figcaption>
    </figure>
  );
}

const fmt = (n: number, more = false) => `${n}${more ? "+" : ""}`;

/** Les chiffres en direct, chacun avec sa page de preuve. */
function Live({ live, failed }: { live: TechLive | null; failed: boolean }) {
  const wait = live === null ? (failed ? "–" : "…") : "–";
  const m = live?.machines ?? null, s = live?.skills ?? null, p = live?.paid ?? null;
  return (
    <section className="tk-live" aria-labelledby="tk-live-h">
      <div className="tk-live-head">
        <h2 id="tk-live-h" className="tk-h2" data-pixel>{live?.demo ? "Example reading" : "Live reading"}</h2>
        <p className="note tk-live-note">
          {live?.demo ? "Example data, not read from Hedera. " : live === null && failed ? "Our indexer cannot be reached right now. Hedera still can. " : "Read now from Hedera testnet by our indexer. "}
          <a href="/proofs">Check each machine yourself</a>
        </p>
      </div>
      <dl className="tk-figs">
        <div className="tk-fig">
          <dt>Machines verified now</dt>
          <dd><span className="tk-num">{m ? fmt(m.verified) : wait}</span></dd>
          <dd className="tk-fig-sub">{m ? <>{m.routeC} route C admissions, {m.routeA} route A · <Proof href={m.registry.href}>{m.registry.label} {m.registry.id}</Proof></> : "not read"}</dd>
        </div>
        <div className="tk-fig">
          <dt>Skills on SkillRegistry</dt>
          <dd><span className="tk-num">{s ? fmt(s.total) : wait}</span></dd>
          <dd className="tk-fig-sub">{s ? <>{s.verified} verified, {s.flagged} flagged · <a href="/skills">the store</a></> : "not read"}</dd>
        </div>
        <div className="tk-fig">
          <dt>Paid calls settled</dt>
          <dd><span className="tk-num tk-num-money">{p ? fmt(p.settled, p.more) : wait}</span></dd>
          <dd className="tk-fig-sub">{p ? (p.last ? <>x402, in the machines' books · <Proof href={p.last.href}>the newest on HashScan</Proof></> : "x402, in the machines' books") : "not read"}</dd>
        </div>
      </dl>
      {live?.deployment && (live.deployment.contracts.length > 0 || live.deployment.topics.length > 0) && (
        <div className="tk-ids">
          <p className="tk-ids-h">Contracts</p>
          <ul>{live.deployment.contracts.map((c: Link) => <li key={c.label}><Proof href={c.href}><code>{c.label}</code> {c.id}</Proof></li>)}</ul>
          <p className="tk-ids-h">Platform topics (HCS)</p>
          <ul>{live.deployment.topics.map((t: Link) => <li key={t.label}><Proof href={t.href}><code>{t.label}</code> {t.id}</Proof></li>)}</ul>
        </div>
      )}
    </section>
  );
}

type Block = { id: string; title: string; lines: ReactNode[]; links: ReactNode };

function blocks(live: TechLive | null): Block[] {
  const ids = live?.deployment;
  const contract = (name: string) => ids?.contracts.find((c) => c.label === name) ?? null;
  const topic = (name: string) => ids?.topics.find((t) => t.label === name) ?? null;
  const chain = (l: Link | null) => (l ? <Proof href={l.href}><code>{l.label}</code> on HashScan</Proof> : null);
  return [
    {
      id: "machines",
      title: "Verified machines",
      lines: [
        <>Each machine runs in Intel TDX at Phala Cloud (dstack 0.6.6). Its keys are born in its memory and never leave it.</>,
        <>Intel signs a quote that binds those keys to the exact image. Our verifier checks the quote; Hedera checks the verifier's signature (route C). The raw quote is on the <code>machines</code> topic, for anyone to check again.</>,
        <><code>EnclaveRegistry</code> admits a key for one role for 8 days. Our bridge and MCP server send no byte to a machine whose key is not admitted for that role.</>,
        <>Route A, the quote checked by the contract itself, is written but not switched on: Phala's quotes carry dstack's version 3 config, which it does not read yet.</>,
      ],
      links: <><a href="/proofs">Proofs, machine by machine</a>{chain(contract("EnclaveRegistry"))}{chain(topic("machines"))}</>,
    },
    {
      id: "payments",
      title: "Paid in USDC, with a receipt",
      lines: [
        <>x402 on Hedera: the machine answers 402, your agent pays in Circle's test USDC, Blocky402 settles it.</>,
        <>The private AI is priced by the size of each request, from 0.015 USDC a call, in packs of ten units (0.15 USDC).</>,
        <>Every paid call gets a receipt signed by the machine's admitted key.</>,
        <>Each machine keeps its own books on an HCS topic: every sale, every cost, every price change.</>,
      ],
      links: <><a href="/data-seller">The data seller's books</a><a href="/inference">The AI's prices</a></>,
    },
    {
      id: "skills",
      title: "Sealed skills",
      lines: [
        <>A skill runs in two parts: a gate that holds the network and the payment, and a worker with no network that only sees <code>/in</code> and <code>/out</code>.</>,
        <>Our verifier builds the image from source, then marks the skill verified or flagged on <code>SkillRegistry</code>. Flagged still runs sealed: it reaches nothing.</>,
        <>Your agent gets a <code>SKILL.md</code> made from the manifest whose hash is on Hedera. Of the creator's words, only the skill id and a filtered summary reach it.</>,
        <>After settlement, the machine keeps the cost of its own AI and splits the rest 85/10/5 (creator, operator, platform) in one HTS transfer.</>,
      ],
      links: <><a href="/skills">The skill store</a><a href="/trapped">Same trapped skill, two fates</a>{chain(contract("SkillRegistry"))}{chain(topic("skills"))}</>,
    },
    {
      id: "agents",
      title: "Online agents under your rules",
      lines: [
        <>Your <code>AgentVault</code> holds no money: it spends from your account through two HIP-336 allowances.</>,
        <>It refuses on chain what breaks your rules: over the daily cap or the per-swap cap, under the price floor, to a route you did not allow.</>,
        <>Smart DCA+ reads Chainlink and Supra, quotes SaucerSwap V1 and V2, and takes the one that pays more. Every decision and its reason is on its HCS journal.</>,
        <>You stop it and cut its allowances from your own wallet, without our machines.</>,
      ],
      links: <><a href="/agents">The agents' books</a><a href="/templates">Templates</a>{chain(contract("AgentVaultFactory"))}</>,
    },
    {
      id: "ai",
      title: "Private AI for your coding agent",
      lines: [
        <>A local bridge speaks the OpenAI and Anthropic APIs to Claude Code or OpenCode.</>,
        <>Each request is sealed (HPKE) to the gateway's key admitted on Hedera; the bridge checks that admission again every 10 minutes.</>,
        <>The gateway reaches RedPill's GPU enclave over pinned TLS, and forwards nothing when the GPU proof failed or expired.</>,
        <>Open models only: DeepSeek V4.1 Flash by default, GLM-5.3 as an option.</>,
      ],
      links: <><a href="/inference">Private AI for your agent</a></>,
    },
    {
      id: "discovery",
      title: "Identity and discovery",
      lines: [
        <>Each admitted machine has an ERC-8004 identity. <code>EnclaveRegistry</code> writes its verdict on the ERC-8004 validation registry, tagged <code>tdx-dcap-verifier</code>: it never claims an on-chain quote check.</>,
        <>Every 402 answer carries x402's Bazaar extension, so other agents can find the service.</>,
        <>The site serves a UCP profile and an Agent Skills index for agents that look for skills.</>,
      ],
      links: <><a href="/.well-known/ucp">UCP profile</a><a href="/.well-known/agent-skills/index.json">Agent Skills index</a></>,
    },
  ];
}

export const LIMITS_URL = `${REPO_URL}/blob/main/docs/limits.md`;

export function TechBody({ live, failed }: { live: TechLive | null; failed: boolean }) {
  return (
    <>
      <header className="tk-hero">
        <h1 className="tk-title">Technology</h1>
        <p className="lead tk-lead">How {BRAND.displayName} keeps one rule: nothing touches your code, your files or your money unless the machine was verified and its proof made public on Hedera first.</p>
        <p className="note tk-hero-note">Every line below links to its proof. Hedera testnet only.</p>
      </header>
      <Schema />
      <Live live={live} failed={failed} />
      <div className="tk-blocks">
        {blocks(live).map((b) => (
          <section key={b.id} id={b.id} className="tk-block" aria-labelledby={`tk-${b.id}-h`}>
            <h2 id={`tk-${b.id}-h`} className="tk-h2" data-pixel>{b.title}</h2>
            <ul className="tk-lines">{b.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
            <p className="tk-links">{b.links}</p>
          </section>
        ))}
        <HederaAgents />
        <Tokenomics />
      </div>
      <section className="sheet tk-limits" aria-labelledby="tk-limits-h">
        <h2 id="tk-limits-h" className="tk-h2 tk-h2-ink" data-pixel>What we do not claim</h2>
        <ul className="tk-lines">
          <li>Route C trusts our verifier's key for the Intel check. The raw quote is public: check it again.</li>
          <li>An attestation proves what a machine runs, not that the code has no bug.</li>
          <li>The machines' cost at Phala and the AI provider's bill are declared in the books, not proved.</li>
          <li>Outside buyers: one so far. Every other buyer is one of our own test accounts.</li>
          <li>Hedera testnet only. No real funds, no advice: an agent runs the rules its owner wrote.</li>
        </ul>
        <p className="tk-links"><Proof href={LIMITS_URL}>Every limit, one line each</Proof></p>
      </section>
    </>
  );
}
