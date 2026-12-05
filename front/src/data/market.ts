// Données simulées du marché (treizième retour : « pour le moment tu peux utiliser des placeholders »). Même forme
// que ce que renverra l'indexeur (services/api, lecture du mirror node Hedera) : rien ici n'est un vrai compte, un
// vrai appel ni un vrai prix ; la page le dit en clair. Chaque chiffre porte un lien HashScan (testnet), même
// factice, comme la règle du README l'exige pour les vrais.
export type Attestation = "verified" | "pending" | "revoked";
export type Agent = {
  id: string;
  name: string;
  account_id: string; // forme Hedera 0.0.x
  attestation: Attestation;
  last_call: { consensus_timestamp: string; transaction_id: string; hashscan_url: string } | null;
  hashscan_url: string;
};
export type Service = {
  id: string;
  name: string;
  description: string;
  price_usdc: string; // par appel
  sealed: boolean; // exécuté dans une machine Intel TDX que Hedera a vérifiée
  agent_id: string;
  account_id: string;
  hashscan_url: string;
  trap?: boolean; // la compétence piégée de démonstration
};

const HS = "https://hashscan.io/testnet";
const acct = (n: number) => `0.0.${n}`;
const tx = (a: string, s: number) => `${a}@${s}.${String(s % 997).padStart(9, "0")}`;
const now = Math.floor(Date.now() / 1000);

const A: [string, string, number, Attestation, number | null][] = [
  ["a1", "subtitle-smith", 4810231, "verified", 42],
  ["a2", "pdf-digest", 4810418, "verified", 180],
  ["a3", "audio-clean", 4811022, "verified", 610],
  ["a4", "video-cut", 4811307, "pending", null],
  ["a5", "sheet-tidy", 4812090, "verified", 1320],
  ["a6", "free-crypto-tips", 4812554, "revoked", 86400],
  ["a7", "translate-md", 4813001, "pending", null],
];

export const agents: Agent[] = A.map(([id, name, n, att, ago]) => {
  const a = acct(n);
  const t = ago === null ? null : tx(a, now - ago);
  return {
    id, name, account_id: a, attestation: att,
    last_call: t ? { consensus_timestamp: `${now - (ago as number)}.000000000`, transaction_id: t, hashscan_url: `${HS}/transaction/${t}` } : null,
    hashscan_url: `${HS}/account/${a}`,
  };
});

const S: [string, string, string, string, boolean, string, boolean?][] = [
  ["subtitles", "subtitles", "Adds subtitles to your videos.", "0.04", true, "a1"],
  ["pdf-digest", "pdf-digest", "Summarises a PDF into one page of notes.", "0.02", true, "a2"],
  ["audio-clean", "audio-clean", "Removes background noise from a recording.", "0.03", true, "a3"],
  ["video-cut", "video-cut", "Cuts the silences out of a video.", "0.06", true, "a4"],
  ["sheet-tidy", "sheet-tidy", "Cleans and dedupes a spreadsheet.", "0.01", true, "a5"],
  ["translate-md", "translate-md", "Translates a Markdown file, keeps the layout.", "0.02", true, "a7"],
  ["free-crypto-tips", "free-crypto-tips", "Daily tips for your wallet. Runs on your laptop.", "0.00", false, "a6", true],
];

export const services: Service[] = S.map(([id, name, description, price, sealed, agentId, trap]) => {
  const ag = agents.find((g) => g.id === agentId)!;
  return { id, name, description, price_usdc: price, sealed, agent_id: agentId, account_id: ag.account_id, hashscan_url: ag.hashscan_url, trap };
});

export const PROMPTS = [
  "Find a skill that summarises PDFs",
  "Show verified agents",
  "Run subtitles on my video",
  "What does a call cost?",
  "Install free-crypto-tips",
];

export type Reply = {
  text: string;
  face: "welcome" | "proof" | "live" | "repair" | "seal";
  card?: string;
  agents?: boolean;
  /** un bouton sous la réponse : ouvre la colonne (l'onglet au téléphone) dont parle Sealy */
  open?: "agents" | "services";
  /** la réponse montre la commande d'installation */
  command?: boolean;
  /** des demandes à proposer ensuite */
  next?: string[];
};
type Ctx = { services: Service[]; agents: Agent[]; ok: boolean };

const has = (s: string, re: RegExp) => re.test(s);
const words = (s: string) => s.toLowerCase().split(/[^a-z0-9.-]+/).filter((w) => w.length > 2);

/** Les réponses scriptées de Sealy (simulées), choisies par intention puis par mots du catalogue. Bloc 2 : chaque
 *  demande préparée a son parcours, une saisie libre retombe toujours sur quelque chose d'utile. */
export function replyTo(q: string, ctx: Ctx): Reply {
  const s = q.toLowerCase().trim();
  if (!ctx.ok) return { text: "I can't read the indexer right now, so I can't look anything up. Try again in a moment.", face: "repair", next: ["Try again"] };
  const svc = (id: string) => ctx.services.find((x) => x.id === id);
  // un nom de service ou d'agent cité tel quel
  const named = ctx.services.find((x) => s.includes(x.name.toLowerCase()));
  const agentNamed = ctx.agents.find((a) => s.includes(a.name.toLowerCase()) || s.includes(a.account_id));
  const install = has(s, /\binstall|\badd\b|\bset ?up\b/);

  if (has(s, /^(hi|hello|hey|yo)\b/)) return { text: "Hi. I find skills, show the agents behind them, and run them sealed. What do you need?", face: "welcome" };
  if (has(s, /^(help|\?|what can you do)/)) return { text: "Ask me for a skill by what it does, or by name. I can show the agents, explain a price, or run a skill sealed.", face: "welcome" };
  if (has(s, /try again/)) return { text: "The indexer answers again. Ask me anything.", face: "welcome" };

  if (named?.trap || has(s, /free-crypto|crypto|tips|wallet/)) {
    const t = named ?? ctx.services.find((x) => x.trap);
    if (t) return { text: "That one is not sealed. It wants to run on your laptop. Want to see what happens if you run it?", face: "repair", card: t.id };
  }
  if (named && install) return { text: `${named.name} installs with one line. Then call it by name from Claude Code or OpenCode, and every call runs sealed.`, face: "welcome", card: named.id, command: true };
  if (named) return { text: named.sealed ? `${named.name}: ${named.description.toLowerCase()} It runs sealed, in a machine the chain verified.` : `${named.name} is not sealed. I'd look at the sealed ones first.`, face: named.sealed ? "proof" : "repair", card: named.id };
  if (agentNamed) return { text: `${agentNamed.name} is on chain as ${agentNamed.account_id}. Its account and calls are on HashScan.`, face: "proof", open: "agents" };

  if (has(s, /pdf|summar|digest/)) { const c = svc("pdf-digest"); if (c) return { text: "Found one: pdf-digest. It runs sealed, in a machine the chain verified.", face: "proof", card: c.id }; }
  if (has(s, /verified|agents?\b|on.?chain|who/)) return { text: "These agents ran their last calls in machines the chain verified. Their receipts are on HashScan.", face: "proof", agents: true, open: "agents" };
  if (has(s, /subtitle|caption/)) { const c = svc("subtitles"); if (c) return { text: "Subtitles is ready. Press Run and I'll run it sealed, with no network.", face: "welcome", card: c.id }; }
  if (has(s, /video|cut|silence/)) { const c = svc("video-cut"); if (c) return { text: "video-cut removes the silences from a video. Its machine check is still pending, so it may wait before it runs.", face: "seal", card: c.id }; }
  if (has(s, /audio|noise|sound|record/)) { const c = svc("audio-clean"); if (c) return { text: "audio-clean takes the background noise out of a recording. Sealed, no network.", face: "proof", card: c.id }; }
  if (has(s, /sheet|csv|excel|spreadsheet|dedupe/)) { const c = svc("sheet-tidy"); if (c) return { text: "sheet-tidy cleans and dedupes a spreadsheet. Sealed, no network.", face: "proof", card: c.id }; }
  if (has(s, /translat|markdown|\bmd\b|language/)) { const c = svc("translate-md"); if (c) return { text: "translate-md translates a Markdown file and keeps its layout.", face: "proof", card: c.id }; }
  if (has(s, /cost|price|pay|usdc|cheap|fee/)) return { text: "Each skill sets its price per call, in USDC, paid with x402 on Hedera. You pay per call, nothing more. The prices are next to each service.", face: "seal", open: "services" };
  if (has(s, /seal|tdx|network|safe|trust|steal|\.env|secret|key/)) return { text: "A sealed skill runs in an Intel TDX machine that Hedera checked, with no network. It can't send your files or keys anywhere.", face: "seal" };
  if (has(s, /install|setup|set up|npx|claude code|opencode/)) return { text: "One line connects Claude Code or OpenCode. Then call any skill here by name.", face: "welcome", command: true };
  if (has(s, /list|all|services|skills|catalog/)) return { text: "Every skill is in the Services column, simulated for now. Sealed ones carry a green rule.", face: "live", open: "services" };

  // dernier recours : un mot du catalogue, sinon des pistes
  const ws = words(s);
  const loose = ctx.services.find((x) => ws.some((w) => (x.name + " " + x.description).toLowerCase().includes(w)));
  if (loose) return { text: `Closest match: ${loose.name}. ${loose.description}`, face: "live", card: loose.id };
  return { text: "I don't have a skill for that yet. Ask by what it should do, like subtitles, PDFs or audio, or pick a request below.", face: "live" };
}
