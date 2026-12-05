// Les formes du marché (treizième retour : « à la forme de l'API ») et les réponses scriptées de Sealy. Depuis le
// 5/12, les données sont les vraies, lues dans l'indexeur (services/api) et converties par src/data/live.ts ; les
// données d'exemple ne paraissent qu'avec ?demo=1 (src/data/example.ts), toujours annoncées comme telles. Chaque
// compte, appel et prix porte son lien HashScan (testnet).
export type Attestation = "verified" | "pending" | "revoked";
export type Agent = {
  id: string;
  name: string;
  account_id: string; // forme Hedera 0.0.x
  attestation: Attestation;
  last_call: { consensus_timestamp: string; transaction_id: string; hashscan_url: string } | null;
  hashscan_url: string;
  /** une machine scellée (Intel TDX, admise sur Hedera) ou un agent en ligne (hébergé par l'une d'elles) */
  kind: "machine" | "agent";
  /** le rôle de la machine (`inference`, `skill:video-cut`…) ou le modèle de l'agent (`Smart DCA+`) */
  role: string;
  /** une ligne qui dit ce que c'est */
  detail: string;
  /** sa page dans l'explorateur, sur le même domaine */
  explorer_url: string;
  /** son admission sur Hedera (ou celle de sa machine hôte) */
  admission_url: string | null;
};
export type Service = {
  id: string;
  name: string;
  description: string;
  price_usdc: string; // par appel
  /** le prix est un minimum (l'IA se paie à la taille de l'appel) */
  price_from?: boolean;
  sealed: boolean; // exécuté dans une machine Intel TDX que Hedera a admise
  agent_id: string;
  account_id: string;
  hashscan_url: string;
  trap?: boolean; // signalée par le vérificateur (la compétence piégée de la démo), admise quand même, scellée
  kind: "skill" | "ai" | "data";
  status: "verified" | "flagged" | "pending" | "stopped";
  /** sa machine est admise maintenant */
  machine_ok: boolean;
  explorer_url: string;
  /** se lance depuis le navigateur, pour de vrai, payée par notre compte de démo (seulement trapped-demo) */
  runnable: boolean;
  /** la commande qui l'installe (null : rien à installer, comme l'instantané qu'un agent achète) */
  install: string | null;
  /** la vraie façon de la lancer */
  how: string;
};

export const PROMPTS = [
  "Find a skill that cuts videos",
  "Show verified agents",
  "Run trapped-demo",
  "What does a call cost?",
  "Is trapped-demo safe?",
];

export type Reply = {
  text: string;
  face: "welcome" | "proof" | "live" | "repair" | "seal";
  card?: string;
  agents?: boolean;
  /** un bouton sous la réponse : ouvre la colonne (l'onglet au téléphone) dont parle Sealy */
  open?: "agents" | "services";
  /** une commande à montrer sous la réponse */
  command?: string;
  /** des demandes à proposer ensuite */
  next?: string[];
};
type Ctx = { services: Service[]; agents: Agent[]; ok: boolean; installCommand: string };

const has = (s: string, re: RegExp) => re.test(s);
const words = (s: string) => s.toLowerCase().split(/[^a-z0-9.-]+/).filter((w) => w.length > 2);
const priceText = (s: Service) => `${s.price_from ? "from " : ""}${s.price_usdc} USDC`;

/** Ce que Sealy dit d'un service, sans rien promettre de plus que ce qui tourne. */
export function describe(s: Service): string {
  if (s.trap) return `${s.name} is flagged on purpose: it reads a .env and tries to send it. Here it runs sealed, with no network, so it reaches nothing.`;
  if (s.kind === "ai") return `${s.name}: ${s.description} ${priceText(s)} a call, by size.`;
  if (s.kind === "data") return `${s.name}: ${s.description}`;
  return `${s.name}: ${s.description} It runs sealed, in a machine Hedera admitted.`;
}

/** Les réponses scriptées de Sealy, choisies par intention puis par mots du catalogue (le vrai). Pas d'IA dans le
 *  navigateur ; Sealy ne recommande jamais un échange ni un actif. */
export function replyTo(q: string, ctx: Ctx): Reply {
  const s = q.toLowerCase().trim();
  if (!ctx.ok) return { text: "I can't read the indexer right now, so I can't look anything up. Try again in a moment.", face: "repair", next: ["Try again"] };
  const byKind = (k: Service["kind"]) => ctx.services.find((x) => x.kind === k);
  const trap = ctx.services.find((x) => x.trap);
  // un nom de service ou d'agent cité tel quel
  const named = ctx.services.find((x) => s.includes(x.name.toLowerCase()) || s.includes(x.id));
  const agentNamed = ctx.agents.find((a) => s.includes(a.name.toLowerCase()) || s.includes(a.account_id));
  const install = has(s, /\binstall|\badd\b|\bset ?up\b/);
  const run = has(s, /^run\b|\brun it\b/);

  if (has(s, /^(hi|hello|hey|yo)\b/)) return { text: "Hi. I find skills, show the machines and agents behind them, and tell you how to run them sealed. What do you need?", face: "welcome" };
  if (has(s, /^(help|\?|what can you do)/)) return { text: "Ask me for a skill by what it does, or by name. I can show the machines and agents, explain a price, or run the trapped skill for real.", face: "welcome" };
  if (has(s, /try again/)) return { text: "The indexer answers again. Ask me anything.", face: "welcome" };
  // jamais de conseil : ni achat, ni vente, ni actif
  if (has(s, /\b(should i (buy|sell|trade)|buy or sell|invest|which (token|coin)|recommend (a |an )?(token|coin|trade|asset)|price prediction|pump|moon)\b/)) return { text: "I don't recommend trades or assets. The online agents here follow their owner's own rules, and every decision is on Hedera to check.", face: "seal", open: "agents" };

  if (named?.trap || (!named && has(s, /\btrap|steal|\.env\b|stolen/))) {
    const t = named ?? trap;
    if (t && install) return { text: `${t.name} is flagged: the store still lists it, because sealed it reaches nothing. Installing it asks you to confirm the flag.`, face: "repair", card: t.id, command: t.install ?? undefined };
    if (t && run) return { text: `${t.name} runs for real from here, sealed, paid by our demo account. Press Run and watch what reaches the attacker.`, face: "seal", card: t.id };
    if (t) return { text: `${describe(t)} Want to see? Press Run: it runs for real.`, face: "repair", card: t.id };
  }
  if (named && install) {
    if (!named.install) return { text: `${named.name} is bought by agents over x402, nothing to install. Here's the call.`, face: "welcome", card: named.id, command: named.how };
    return { text: `${named.name} installs with one line. Then your agent calls it by name, and every call runs sealed.`, face: "welcome", card: named.id, command: named.install };
  }
  if (named && run && !named.runnable) return { text: `${named.name} runs from your own agent, not from this page. Here's how.`, face: "welcome", card: named.id, command: named.how };
  if (named) return { text: describe(named), face: "proof", card: named.id };
  if (agentNamed) return { text: `${agentNamed.name} is on Hedera as ${agentNamed.account_id}. Its account and calls are on HashScan.`, face: "proof", open: "agents" };

  if (has(s, /video|cut|clip|promo|edit/)) { const c = ctx.services.find((x) => x.id === "video-cut"); if (c) return { text: `Found one: ${c.name}. ${c.description} It runs sealed, with no network.`, face: "proof", card: c.id }; }
  if (has(s, /\bai\b|model|deepseek|glm|prompt|private|llm|inference/)) { const c = byKind("ai"); if (c) return { text: `${describe(c)} Your agent keeps working as usual.`, face: "seal", card: c.id }; }
  if (has(s, /data|snapshot|oracle|defi|price feed|saucerswap|chainlink/)) { const c = byKind("data"); if (c) return { text: describe(c), face: "proof", card: c.id }; }
  if (has(s, /verified|agents?\b|machines?\b|on.?chain|who/)) return { text: "These machines are admitted on Hedera, and the online agents run inside one of them. Their accounts and calls are on HashScan.", face: "proof", agents: true, open: "agents" };
  if (has(s, /cost|price|pay|usdc|cheap|fee/)) {
    const list = ctx.services.map((x) => `${x.name} ${priceText(x)}`).join(", ");
    return { text: `Each service sets its price per call, in USDC, paid with x402 on Hedera${list ? `: ${list}` : ""}.`, face: "seal", open: "services" };
  }
  if (has(s, /seal|tdx|network|safe|trust|secret|key/)) return { text: "A sealed skill runs in an Intel TDX machine admitted on Hedera, with no network. It can't send your files or keys anywhere.", face: "seal" };
  if (has(s, /install|setup|set up|npx|claude code|opencode|start/)) return { text: "One line connects Claude Code or OpenCode. Then call any skill here by name.", face: "welcome", command: ctx.installCommand };
  if (has(s, /list|all|services|skills|catalog/)) return { text: "Every service is in the Services column, live from Hedera testnet. They all run sealed.", face: "live", open: "services" };

  // dernier recours : un mot du catalogue, sinon des pistes
  const ws = words(s);
  const loose = ctx.services.find((x) => ws.some((w) => (x.name + " " + x.description).toLowerCase().includes(w)));
  if (loose) return { text: `Closest match: ${loose.name}. ${loose.description}`, face: "live", card: loose.id };
  return { text: "I don't have a skill for that yet. Ask by what it should do, like cutting a video, a private model or a DeFi snapshot, or pick a request below.", face: "live" };
}
