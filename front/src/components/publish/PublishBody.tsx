// Le corps de la page Publish (5/12, JB : « une page publish où il y a “publish a skill” et “publish an agent”, les
// deux » ; « on valide les skills ou les agents créés par la communauté ; ceux qui sont validés, quand ils sont
// utilisés, reçoivent une partie de la paye ; explique la tokenomics » ; « il faut se connecter avec le wallet pour
// profiter de tout »). Le style est celui de la page Technologie (tech.css : le verre sur l'eau, les capitales
// étroites) et les onglets ceux de la page Proofs. Le texte suit docs/creators.md et docs/tokenomics.md : ce qui
// tourne est dit tel quel, dont la paie des créateurs de modèles d'agents (règle v2 du pool, docs/tokenomics.md § 2) :
// en service, mais tous les modèles sont à nous aujourd'hui, donc aucun créateur de modèle n'est payé.
// Les étapes d'une compétence suivent docs/creators.md § 4 : notre build et notre rapport, puis la publication par le
// créateur avec notre manifest final, puis notre statut sur Hedera et la machine (SkillRegistry refuse un statut avant).
// Rendu pur (aucun accès au navigateur) : la page (src/pages/Publish.tsx) lui passe l'état, le test le rend côté serveur.
import { useState, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Tokenomics } from "@/components/tech/Tokenomics";
import { REPO_URL, oneShotCommand } from "@/lib/brand";
import { HASHSCAN } from "@/data/live";
import { EPOCH_1, TOKENOMICS_URL } from "@/sections/recorded";
import { USDC_TOKEN_ID, shortAddress, type HederaAccount, type StoreSkill } from "@/lib/wallet";

export type PublishTab = "skill" | "agent";

export type WalletView =
  | { state: "none" }
  | { state: "idle"; note?: string }
  | { state: "connecting" }
  | { state: "error"; message: string }
  | { state: "wrong-chain"; address: string; note?: string }
  | { state: "connected"; address: string; account: HederaAccount | null; accountFailed: boolean; skills: StoreSkill[] | null; agents: number | null };

/** L'onglet d'une ancre : /publish#agent ouvre « Publish an agent », toute autre ancre « Publish a skill ». */
export const tabOfHash = (hash: string): PublishTab => (hash.replace(/^#/, "").toLowerCase() === "agent" ? "agent" : "skill");
/** Les ancres qui choisissent un onglet ; une autre (le lien d'évitement, #pb-main) ne change pas d'onglet. */
export const isTabHash = (hash: string): boolean => ["", "#", "#skill", "#agent"].includes(hash.toLowerCase());

/** A template launched with one sentence (the indexer's `/api/templates`; the data seller, a machine of its own, is not one). */
export type Template = { name: string; sentence: string };

export type PublishProps = {
  tab: PublishTab;
  onTab?: (tab: PublishTab) => void;
  wallet: WalletView;
  onConnect?: () => void;
  onSwitch?: () => void;
  onDisconnect?: () => void;
  /** Les compétences de SkillRegistry (null : pas encore lues). */
  store: StoreSkill[] | null;
  storeFailed: boolean;
  /** Les modèles d'agents de l'indexeur (null : pas encore lus ou illisibles). */
  templates: Template[] | null;
};

/** The templates launched with one sentence; the data seller is a machine of its own (the Templates tab says so too). */
export function templatesOf(json: unknown): Template[] {
  const list = typeof json === "object" && json !== null ? (json as { templates?: unknown }).templates : null;
  if (!Array.isArray(list)) throw new Error("templates: expected a list");
  return list.flatMap((t) => {
    const { id, name, sentence } = (typeof t === "object" && t !== null ? t : {}) as Record<string, unknown>;
    return id !== "data-seller" && typeof name === "string" && typeof sentence === "string" && sentence.length <= 200 ? [{ name, sentence }] : [];
  });
}

export const CREATORS_URL = `${REPO_URL}/blob/main/docs/creators.md`;
export const RECIPES_URL = `${REPO_URL}/tree/main/enclave/fleet-host/recipes`;
export const PULLS_URL = `${REPO_URL}/pulls`;
/** The public list of agent template creators the pool pays under rule v2 (docs/tokenomics.md § 2). */
export const TEMPLATE_CREATORS_URL = `${REPO_URL}/blob/main/deployments/template-creators.hedera-testnet.json`;

function Out({ href, children }: { href: string; children: ReactNode }) {
  return <a className="tk-proof" href={href} target="_blank" rel="noreferrer">{children}<span className="sr-only"> (opens HashScan or GitHub)</span></a>;
}

/** Une commande à copier, en bande de papier comme la bande d'installation. */
function Code({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); } catch { /* le presse-papiers peut être refusé : le texte reste sélectionnable */ }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };
  return (
    <div className="pb-code">
      <pre tabIndex={0} aria-label={label}><code>{text}</code></pre>
      <button type="button" className="pb-copy" onClick={copy} aria-live="polite" aria-label={copied ? "Copied" : `Copy: ${label}`}>{copied ? "Copied" : "Copy"}</button>
    </div>
  );
}

type Step = { title: string; who: "you" | "we"; body: ReactNode; code?: { text: string; label: string } };

function Steps({ steps, label }: { steps: Step[]; label: string }) {
  return (
    <ol className="pb-steps" aria-label={label}>
      {steps.map((s, i) => (
        <li key={s.title} className="pb-step">
          <span className="pb-step-n" aria-hidden="true">{String(i + 1).padStart(2, "0")}</span>
          <div className="pb-step-body">
            <h4 className="pb-step-h">{s.title} <span className={`pb-who pb-who-${s.who}`}>{s.who === "you" ? "you" : "our admins"}</span></h4>
            <div className="pb-step-text">{s.body}</div>
            {s.code && <Code text={s.code.text} label={s.code.label} />}
          </div>
        </li>
      ))}
    </ol>
  );
}

const usdcLine: Record<NonNullable<HederaAccount["usdc"]>, string> = {
  associated: "Ready: your account is associated with Circle USDC, so your share of each call can arrive.",
  auto: "Not associated with Circle USDC yet, but your account has a free automatic association slot: a payout can still arrive. Associating is safer.",
  missing: `Associate Circle USDC (${USDC_TOKEN_ID}) before your first paid call: otherwise Hedera refuses the transfer, the machine lists your share in failedSplits (its GET /skill), and nothing pays it automatically.`,
};
const NOT_READ = "Not read: the mirror node cannot be reached right now. This page reads it again every 30 s.";

/** La ligne « Payouts in USDC » : ce que le mirror node a dit, ou qu'il n'a pas pu le dire ; jamais un tiret muet. */
function payoutLine(a: HederaAccount | null, failed: boolean): string {
  if (a === null) return failed ? NOT_READ : "Reading…";
  if (!a.account) return "No account yet, so nothing can be paid to it.";
  return a.usdc ? usdcLine[a.usdc] : NOT_READ;
}

/** Le wallet : pourquoi le connecter, puis ce que Hedera et notre indexeur savent de lui. */
export function WalletPanel({ wallet, onConnect, onSwitch, onDisconnect }: Pick<PublishProps, "wallet" | "onConnect" | "onSwitch" | "onDisconnect">) {
  return (
    <section className="tk-block pb-wallet" aria-labelledby="pb-wallet-h">
      <div className="pb-wallet-head">
        <h2 id="pb-wallet-h" className="tk-h2" data-pixel>Your wallet</h2>
        {wallet.state === "connected" || wallet.state === "wrong-chain"
          ? <Button variant="paper" onClick={onDisconnect}>Disconnect</Button>
          : <Button variant="paper" onClick={onConnect} disabled={wallet.state === "connecting" || wallet.state === "none"}>{wallet.state === "connecting" ? "Connecting…" : "Connect wallet"}</Button>}
      </div>
      <p className="ch-para pb-wallet-why">
        Connect your wallet to get everything: as a creator, your share of every paid call is sent to it; as an owner,
        your online agents spend from it, within your rules; as a payer, your votes come from it. This page only reads
        your address: it asks for no signature and sends no transaction.
      </p>
      <div className="pb-wallet-state" aria-live="polite">
        {wallet.state === "none" && (
          <p className="note">No browser wallet found. Install MetaMask or another EVM wallet, then come back: this page adds Hedera testnet to it. In OpenCode or Claude Code, the one-line install makes a wallet for you.</p>
        )}
        {wallet.state === "idle" && <p className="note">{wallet.note ?? "Not connected."}</p>}
        {wallet.state === "connecting" && <p className="note">Waiting for your wallet…</p>}
        {wallet.state === "error" && <p className="note pb-warn">{wallet.message}</p>}
        {wallet.state === "wrong-chain" && (
          <div className="pb-wallet-row">
            <p className="note pb-warn">{wallet.note ? `${wallet.note} ` : ""}Your wallet ({shortAddress(wallet.address)}) is on another network. Everything here is on Hedera testnet.</p>
            <Button variant="paper" onClick={onSwitch}>Switch to Hedera testnet</Button>
          </div>
        )}
        {wallet.state === "connected" && <Connected wallet={wallet} />}
      </div>
    </section>
  );
}

function Connected({ wallet }: { wallet: Extract<WalletView, { state: "connected" }> }) {
  const a = wallet.account;
  return (
    <dl className="pb-facts">
      <div><dt>Address</dt><dd><Out href={`${HASHSCAN}/account/${wallet.address}`}><code>{wallet.address}</code></Out></dd></div>
      <div>
        <dt>Hedera account</dt>
        <dd>{a === null ? (wallet.accountFailed ? NOT_READ : "Reading…") : a.account ? <Out href={`${HASHSCAN}/account/${a.account}`}>{a.account}</Out> : "None yet: an account is created the first time HBAR is sent to this address (the Hedera portal's faucet does it)."}</dd>
      </div>
      <div><dt>Payouts in USDC</dt><dd>{payoutLine(a, wallet.accountFailed)}</dd></div>
      <div>
        <dt>Your skills</dt>
        <dd>{wallet.skills === null ? "…" : wallet.skills.length === 0 ? "None yet: publish one below." : wallet.skills.map((s) => <span key={s.id} className="pb-mine"><a href={`/skills/${s.id}`}>{s.id}</a> {s.version}, {s.status}, {s.price} USDC a call{s.earned !== null ? `, ${s.earned} USDC earned so far` : ""}</span>)}</dd>
      </div>
      <div>
        <dt>Your online agents</dt>
        <dd>{a === null ? (wallet.accountFailed ? NOT_READ : "Reading…") : a.account ? (wallet.agents === null ? <a href={`/agents?owner=${a.account}`}>See them</a> : wallet.agents === 0 ? "None yet: launch one from OpenCode or Claude Code." : <a href={`/agents?owner=${a.account}`}>{wallet.agents} {wallet.agents === 1 ? "agent" : "agents"}</a>) : "None: an agent's owner is a Hedera account."}</dd>
      </div>
    </dl>
  );
}

const CLONE = `git clone ${REPO_URL}.git\ncd Agentic_Market_2026 && pnpm install\nnode skills/_template/scripts/new-skill.ts my-skill\npnpm install`;
const TEST = "pnpm --filter @am/skill-my-skill test\n# optional, with Docker: our verifier's own dry run\nnode services/verifier/src/cli.ts skills/my-skill --dry-run --out /tmp/verify-reports";
const PUBLISH = "node ops/scripts/publish-skill.ts skills/my-skill --report <the report we sent> --no-register --dry-run\nnode ops/scripts/publish-skill.ts skills/my-skill --report <the report we sent> --no-register";
const RECIPE = `// enclave/fleet-host/recipes/myAgent.ts
export const MY_AGENT: RecipeInfo<MyParams> = {
  id: "my-agent",
  name: "My agent",
  usesAi: true, // pays for its AI decisions
  allowedVaultFunctions: ["swap", "topUp"],
  paramsSchema: MyParamsSchema, // the owner's bounds
  defaultTurnSeconds: 3600,
};
// + decide(): one decision per turn`;

/** Les créateurs de dehors, d'après l'indexeur ; rien tant qu'il ne peut pas classer un créateur (I12). */
function outside(store: readonly StoreSkill[]): string {
  if (store.length === 0 || store.some((s) => s.external === null)) return "";
  const n = store.filter((s) => s.external === true).length;
  return n === 0 ? " The first skills are ours; outside creators publish through the reviewed PR path below." : ` ${n} of them from outside creators.`;
}

function SkillTab({ store, storeFailed }: Pick<PublishProps, "store" | "storeFailed">) {
  const verified = store?.filter((s) => s.status === "verified").length ?? 0;
  const flagged = store?.filter((s) => s.status === "flagged").length ?? 0;
  const steps: Step[] = [
    { title: "Start from the template", who: "you", body: <>A sealed skill is a worker with no network: it reads its inputs in <code>/in</code> and writes its outputs in <code>/out</code>. Copy our template under your own skill id.</>, code: { text: CLONE, label: "the template" } },
    { title: "Write it and test it", who: "you", body: <>Change the logic, the manifest's one-line summary and your price (at most 1 USDC a call). The package test runs the same checks as our verifier and must print <code>verified</code>.</>, code: { text: TEST, label: "the tests" } },
    { title: "Send it to us", who: "you", body: <>A pull request that adds only <code>skills/&lt;id&gt;/</code>, with your Hedera account and its EVM address in the manifest: the address of the wallet you connect above. <Out href={PULLS_URL}>Pull requests</Out></> },
    { title: "We build and check it", who: "we", body: <>Our verifier builds your worker from your source, never from an image you send, pins its image by digest, runs it with no network on our own test inputs, and checks the rules and the fingerprints. We send you the report and your final <code>manifest.json</code>, with the image we pinned. You sign its publication yourself on Hedera, below.</> },
    { title: "You publish it on Hedera", who: "you", body: <>Put our final <code>manifest.json</code> in <code>skills/&lt;id&gt;/</code> exactly as sent: Hedera records its exact bytes. Publish with your own account (only the account that publishes is paid): the dry run first, which sends nothing. Then send us the HashScan link and the line the script prints. Your key never leaves your machine; we never ask for it.</>, code: { text: PUBLISH, label: "the publication" } },
    { title: "We set its status and run its machine", who: "we", body: <>We write <code>verified</code> or <code>flagged</code> on <code>SkillRegistry</code> with the report's hash and allow your image; an operator starts your skill's sealed machine, admitted on Hedera before anyone pays it. Your skill then shows in the store, in the Chat and in OpenCode's <code>/sealy-skills</code>.</> },
  ];
  return (
    <div className="pb-panel">
      <section className="tk-block pb-flow" aria-labelledby="pb-skill-h">
        <h3 id="pb-skill-h" className="tk-h2 pb-h">Publish a skill</h3>
        <p className="ch-para pb-lead">Live on Hedera testnet: a skill's creator is paid on every call. Six steps, about fifteen minutes on your side; you need Node 22.18 or later, pnpm 10 and a Hedera testnet ECDSA account with an EVM alias (the publication records the address that signs it).</p>
        <Steps steps={steps} label="Publish a skill, step by step" />
        <p className="tk-links"><Out href={CREATORS_URL}>The creator's guide, in full</Out><a href="/skills">The skill store</a></p>
      </section>
      <section className="tk-block pb-pay" aria-labelledby="pb-skill-pay-h">
        <h3 id="pb-skill-pay-h" className="tk-h2 pb-h">How you get paid</h3>
        <ul className="tk-lines">
          <li>Each paid call is split in one Hedera transfer, made by your skill's own sealed machine: <strong>85&nbsp;% to you</strong>, 10&nbsp;% to the machine's operator, 5&nbsp;% to the platform. At 0.01 USDC a call, you get 0.0085 USDC.</li>
          <li>The creators' pool is paid by us, from the platform's 5&nbsp;%: each epoch, the skills that are verified, used and voted share 70&nbsp;% of it (rule v2) by votes × rating × paid calls; the other 30&nbsp;% goes to the agent templates. Our own skills are never paid.</li>
          <li>A vote costs a real call: only the payer votes, once per paid receipt.</li>
          <li>Epoch 1 is on Hedera ({EPOCH_1.at}): its only eligible skill was ours, so it paid nothing and the pool waits for outside creators.</li>
        </ul>
        <p className="note pb-store" aria-live="polite">
          {store ? <>In the store now: {store.length} {store.length === 1 ? "skill" : "skills"}, {verified} verified and {flagged} flagged.{outside(store)}</> : storeFailed ? "The store cannot be read right now." : "Reading the store…"}
        </p>
        <p className="tk-links"><Out href={EPOCH_1.href}>Epoch 1 on HashScan</Out><Out href={TOKENOMICS_URL}>The tokenomics, rule by rule</Out></p>
      </section>
    </div>
  );
}

function AgentTab({ templates }: Pick<PublishProps, "templates">) {
  const steps: Step[] = [
    { title: "Write a recipe", who: "you", body: <>A recipe is one TypeScript file: the owner's bounds, the vault functions it may call (<code>swap</code>, <code>topUp</code>, <code>pay</code>, <code>pause</code>, <code>requestLarge</code>) and one decision per turn, with its reason. Start from Smart DCA+'s.</>, code: { text: RECIPE, label: "a recipe" } },
    { title: "Send it to us", who: "you", body: <>A pull request with your recipe and its tests. <Out href={RECIPES_URL}>Our recipes</Out></> },
    { title: "We validate it", who: "we", body: <>We read it and test it: it can only act through its owner's vault, within the caps and the price floor that Hedera enforces. It then ships in the fleet host's next image, built from source and admitted on Hedera before any agent runs it.</> },
    { title: "People launch it", who: "you", body: <>Anyone launches it with one sentence, from OpenCode or Claude Code. Every decision and its reason go on Hedera; the owner stops it from their wallet, without us.</>, code: { text: `${oneShotCommand("opencode")}\n# then, in OpenCode: /sealy-agents`, label: "launching an agent" } },
  ];
  return (
    <div className="pb-panel">
      <section className="tk-block pb-flow" aria-labelledby="pb-agent-h">
        <h3 id="pb-agent-h" className="tk-h2 pb-h">Publish an agent</h3>
        <p className="ch-para pb-lead">An online agent is a template run for its owner by our sealed fleet host. Launching one is live; publishing your own template goes through our review.</p>
        <Steps steps={steps} label="Publish an agent, step by step" />
        <p className="note pb-store" aria-live="polite">
          {templates === null ? "Templates you can launch today: not read." : templates.length === 0 ? "No template listed right now." : <>Templates you can launch today, with the sentence to type: {templates.map((t, i) => <span key={t.name}>{i > 0 ? "; " : ""}<strong>{t.name}</strong>, “{t.sentence}”</span>)}.</>}
        </p>
        <p className="tk-links"><a href="/templates">The templates</a><a href="/agents">Online agents, live</a></p>
      </section>
      <section className="tk-block pb-pay" aria-labelledby="pb-agent-pay-h">
        <h3 id="pb-agent-pay-h" className="tk-h2 pb-h">How you get paid</h3>
        <ul className="tk-lines">
          <li>The creators' pool, rule v2: each epoch, <strong>30&nbsp;% of the pool goes to the agent templates</strong> that are validated and used, weighted by the AI decisions their agents paid for. Validated means an agent of it was registered by a fleet host admitted on Hedera.</li>
          <li>Today every template is ours (Smart DCA+, the Sentinel, the threshold order), so nothing is paid to a template creator.</li>
          <li>An outside template comes in through a pull request our admins review, and ships in a fleet host image admitted on Hedera; its creator is then written in our public list and paid from the pool.</li>
          <li>Also live: a sealed agent that sells a service, like our data seller, is paid per call in x402 and keeps its books on Hedera. The way to sell one is a sealed skill.</li>
        </ul>
        <p className="tk-links"><Out href={TEMPLATE_CREATORS_URL}>The template creators' list</Out><a href="/data-seller">The data seller's books</a><Out href={TOKENOMICS_URL}>The tokenomics</Out></p>
      </section>
    </div>
  );
}

const TABS: { key: PublishTab; label: string }[] = [
  { key: "skill", label: "Publish a skill" },
  { key: "agent", label: "Publish an agent" },
];

export function PublishBody(p: PublishProps) {
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const i = TABS.findIndex((t) => t.key === p.tab);
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: TABS.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const t = TABS[(next + TABS.length) % TABS.length]!;
    p.onTab?.(t.key);
    document.getElementById(`pb-tab-${t.key}`)?.focus();
  };
  return (
    <>
      <header className="tk-hero">
        <h1 className="tk-title">Publish</h1>
        <p className="lead tk-lead">Build a sealed skill or an online agent. Our admins validate it before anyone uses it. Today a skill's creator gets 85&nbsp;% of each paid call, and validated agent templates share 30&nbsp;% of the creators' pool.</p>
        <p className="note tk-hero-note">An open market on Hedera testnet: test USDC, no real money.</p>
      </header>
      <WalletPanel wallet={p.wallet} onConnect={p.onConnect} onSwitch={p.onSwitch} onDisconnect={p.onDisconnect} />
      <div className="pb-tabs">
        <div role="tablist" aria-label="What to publish" className="pb-tablist" onKeyDown={onKey}>
          {TABS.map((t, i) => (
            <button key={t.key} id={`pb-tab-${t.key}`} type="button" role="tab" aria-selected={t.key === p.tab} aria-controls="pb-tabpanel" tabIndex={t.key === p.tab ? 0 : -1} className="pb-tab" onClick={() => p.onTab?.(t.key)}>
              <span className="pb-tab-n" aria-hidden="true">{String(i + 1).padStart(2, "0")}</span>{t.label}
            </button>
          ))}
        </div>
      </div>
      <div id="pb-tabpanel" role="tabpanel" aria-labelledby={`pb-tab-${p.tab}`}>
        {p.tab === "skill" ? <SkillTab store={p.store} storeFailed={p.storeFailed} /> : <AgentTab templates={p.templates} />}
      </div>
      <Tokenomics />
    </>
  );
}
