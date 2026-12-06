// Le corps de la page Technologie : ce qu'un juge lit en deux minutes, chaque phrase avec sa preuve. Le texte suit le
// README (« The pieces », « Live on Hedera testnet ») et docs/guarantees.md : rien qui ne soit vrai et prouvé.
// Les chiffres et les identifiants viennent de l'indexeur (src/data/tech.ts), jamais écrits en dur ici. Le dessin
// reprend le vocabulaire du schéma de l'accueil (DemoScene.tsx) : trait pointillé crème pour le code, tirets verts
// pour la preuve, trait plein ocre pour l'argent, pointillé rouge éteint pour ce qui ne sort pas.
// Aucun accès au navigateur au chargement du module : le test le rend côté serveur (test/technology.test.tsx).
import { useEffect, useRef, type ReactNode } from "react";
import { Logo } from "@/components/Logo";
import { Chip, Legend, Packet, Pill as KitPill, Rack, loopSchema } from "@/components/schema/kit";
import { BRAND, REPO_URL } from "@/lib/brand";
import type { Link, TechLive } from "@/data/tech";
import { HederaAgents } from "@/components/tech/HederaAgents";
import { Tokenomics } from "@/components/tech/Tokenomics";


/** Un lien de preuve : une page de l'explorateur (même domaine) ou HashScan (nouvel onglet). */
function Proof({ href, children }: { href: string; children: ReactNode }) {
  const out = /^https:\/\//.test(href);
  return <a className="tk-proof" href={href} {...(out ? { target: "_blank", rel: "noreferrer" } : {})}>{children}{out && <span className="sr-only"> (opens HashScan or GitHub)</span>}</a>;
}


/** Un appel, de bout en bout : la vérification sur Hedera, la demande scellée, le paiement, le reçu et les livres.
 *  2026-12-05 : redessiné à la norme de schéma (design/refs/schemas.md) avec les pièces de l'accueil (src/components/
 *  schema/kit.tsx) : le laptop de l'agent et ses logos, la baie à puce Intel TDX, Hedera ; animé en boucle douce, sans
 *  défilement : chaque connecteur s'allume à son tour, un paquet le parcourt, les autres restent à 45 %. */
const TK_STEPS_WIDE = [
  { group: ".tk-c1", path: [[144, 208], [144, 64], [960, 64], [960, 120]], packet: ".tk-p1" },
  { group: ".tk-c2", path: [[240, 248], [456, 248]], packet: ".tk-p2" },
  { group: ".tk-c3", path: [[240, 296], [456, 296]], packet: ".tk-p3" },
  { group: ".tk-c4", path: [[696, 248], [832, 248], [832, 160], [920, 160]], packet: ".tk-p4" },
];
const TK_STEPS_TALL = [
  { group: ".tk-c1", path: [[120, 80], [24, 80], [24, 600], [168, 600]], packet: ".tk-p1" },
  { group: ".tk-c2", path: [[176, 128], [176, 232]], packet: ".tk-p2" },
  { group: ".tk-c3", path: [[240, 128], [240, 232]], packet: ".tk-p3" },
  { group: ".tk-c4", path: [[304, 400], [344, 400], [344, 600], [232, 600]], packet: ".tk-p4" },
];

function Schema() {
  const wide = useRef<SVGSVGElement>(null);
  const tall = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const a = wide.current ? loopSchema(wide.current, TK_STEPS_WIDE) : () => {};
    const b = tall.current ? loopSchema(tall.current, TK_STEPS_TALL) : () => {};
    return () => { a(); b(); };
  }, []);
  const R = { x: 456, y: 128, w: 240, h: 224 };
  return (
    <figure className="tk-figure" aria-labelledby="tk-fig-cap">
      <svg ref={wide} className="schema-kit tk-schema tk-wide" viewBox="0 0 1152 480" role="img" aria-labelledby="tk-fig-cap">
        {Array.from({ length: 92 }, (_, i) => <rect key={i} x={24 + i * 12} y="359" width="2" height="2" className="ground" />)}
        {/* l'agent, la machine scellée, Hedera */}
        <rect x="48" y="208" width="192" height="120" rx="4" className="obj" />
        <rect x="60" y="220" width="168" height="96" rx="2" className="obj-in" />
        <path d="M24 352 H264 L240 328 H48 Z" className="obj" />
        <Logo name="claudecode" x="80" y="244" w="48" h="48" />
        <Logo name="opencode" x="160" y="244" w="48" h="48" />
        <text x="144" y="392" className="node">Your agent</text>
        <text x="144" y="416" className="tiny">Claude Code, OpenCode</text>
        <Rack {...R} uy={[144]} uh={56} pad={16} />
        <Chip x={R.x + 72} cy={172} size={40} />
        <rect x={R.x + 16} y="216" width={R.w - 32} height="120" rx="2" className="obj-dash" />
        <text x={R.x + R.w / 2} y="282" className="tiny">worker, no network</text>
        <text x={R.x + R.w / 2} y="392" className="node">Sealed machine</text>
        <text x={R.x + R.w / 2} y="416" className="tiny">Intel TDX at Phala</text>
        <circle cx="960" cy="160" r="40" className="obj" />
        <Logo name="hedera" x="936" y="136" w="48" h="48" />
        <text x="960" y="232" className="node">Hedera</text>
        <text x="960" y="256" className="tiny">registry, HCS books</text>
        {/* 1 à 4, chacun son style de trait */}
        <g className="tk-c1"><path d="M144 208 V64 H960 V120" className="ln-proof" /><KitPill x={552} y={64} text="1. admitted on Hedera?" role="proof" /></g>
        <g className="tk-c2"><path d="M240 248 H456" className="ln-code" /><KitPill x={348} y={248} text="2. sealed" role="code" /></g>
        <g className="tk-c3"><path d="M240 296 H456" className="ln-money" /><KitPill x={348} y={296} text="3. x402 USDC" role="money" /></g>
        <g className="tk-c4"><path d="M696 248 H832 V160 H920" className="ln-proof" /><KitPill x={764} y={248} text="4. receipt" role="proof" /></g>
        <path d={`M${R.x + R.w - 16} 304 H800`} className="ln-threat dead" />
        <path d="M800 296 l16 16 M816 296 l-16 16" className="tk-x" />
        <text x="832" y="309" className="tiny start tk-dim">nothing leaves</text>
        <Packet role="proof" className="tk-p1" /><Packet role="code" className="tk-p2" /><Packet role="money" className="tk-p3" /><Packet role="proof" className="tk-p4" />
        <Legend y={456} />
      </svg>
      <svg ref={tall} className="schema-kit tk-schema tk-tall" viewBox="0 0 400 680" role="img" aria-labelledby="tk-fig-cap">
        <rect x="120" y="32" width="160" height="96" rx="4" className="obj" />
        <Logo name="claudecode" x="144" y="56" w="44" h="44" />
        <Logo name="opencode" x="212" y="56" w="44" h="44" />
        <text x="200" y="152" className="node">Your agent</text>
        <Rack x={96} y={232} w={208} h={224} uy={[248]} uh={48} pad={12} />
        <Chip x={176} cy={272} size={32} />
        <rect x="112" y="312" width="176" height="128" rx="2" className="obj-dash" />
        <text x="200" y="380" className="tiny">worker, no network</text>
        <text x="200" y="484" className="node">Sealed machine</text>
        <text x="200" y="506" className="tiny">Intel TDX at Phala</text>
        <circle cx="200" cy="600" r="32" className="obj" />
        <Logo name="hedera" x="180" y="580" w="40" h="40" />
        <text x="200" y="656" className="node">Hedera</text>
        <g className="tk-c1"><path d="M120 80 H24 V600 H168" className="ln-proof" /><KitPill x={92} y={560} text="1. admitted?" role="proof" /></g>
        <g className="tk-c2"><path d="M176 128 V232" className="ln-code" /><KitPill x={176} y={168} text="2. sealed" role="code" /></g>
        <g className="tk-c3"><path d="M240 128 V232" className="ln-money" /><KitPill x={240} y={204} text="3. x402 USDC" role="money" /></g>
        <g className="tk-c4"><path d="M304 400 H344 V600 H232" className="ln-proof" /><KitPill x={344} y={528} text="4. receipt" role="proof" /></g>
        <path d="M112 416 H64" className="ln-threat dead" />
        <path d="M48 408 l16 16 M64 408 l-16 16" className="tk-x" />
        <Packet role="proof" className="tk-p1" /><Packet role="code" className="tk-p2" /><Packet role="money" className="tk-p3" /><Packet role="proof" className="tk-p4" />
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
  const wait = live === null ? (failed ? "?" : "…") : "?";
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
          <dd className="tk-fig-sub">{m ? <>{m.routeC} route C admissions, {m.routeA} route A. <Proof href={m.registry.href}>{m.registry.label} {m.registry.id}</Proof></> : "not read"}</dd>
        </div>
        <div className="tk-fig">
          <dt>Skills on SkillRegistry</dt>
          <dd><span className="tk-num">{s ? fmt(s.total) : wait}</span></dd>
          <dd className="tk-fig-sub">{s ? <>{s.verified} verified, {s.flagged} flagged, in <a href="/skills">the store</a></> : "not read"}</dd>
        </div>
        <div className="tk-fig">
          <dt>Paid calls settled</dt>
          <dd><span className="tk-num tk-num-money">{p ? fmt(p.settled, p.more) : wait}</span></dd>
          <dd className="tk-fig-sub">{p ? (p.last ? <>x402, in the machines' books. <Proof href={p.last.href}>The newest on HashScan</Proof></> : "x402, in the machines' books") : "not read"}</dd>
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
        <>Route A, the quote checked by the contract itself, plugs in without a redeploy; Phala's quotes carry dstack's version 3 config, and route C is the live route.</>,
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

export const LIMITS_URL = `${REPO_URL}/blob/main/docs/guarantees.md`;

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
        <h2 id="tk-limits-h" className="tk-h2 tk-h2-ink" data-pixel>Our guarantees</h2>
        <ul className="tk-lines">
          <li>Every admission is signed by our verifier and the raw Intel quote is published: check it again yourself.</li>
          <li>An attestation proves exactly which image runs; that code is then attacked and mutated in CI before it ships.</li>
          <li>The machine and provider costs are booked line by line on the agent's HCS ledger.</li>
          <li>Revenue from others is the external class only: one buyer so far, CoPay, an outside agent.</li>
          <li>Hedera testnet, no advice: an agent runs the rules its owner wrote, inside on-chain caps.</li>
        </ul>
        <p className="tk-links"><Proof href={LIMITS_URL}>Every design boundary, one line each</Proof></p>
      </section>
    </>
  );
}
