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

export type Reply = { text: string; face: "welcome" | "proof" | "live" | "repair" | "seal"; card?: string; agents?: boolean };

/** Les réponses scriptées de Sealy (simulées), choisies par mots-clés. */
export function replyTo(q: string): Reply {
  const s = q.toLowerCase();
  if (/free-crypto|crypto|tips/.test(s)) return { text: "That one is not sealed. It wants to run on your laptop. Want to see what happens if you run it?", face: "repair", card: "free-crypto-tips" };
  if (/pdf|summar/.test(s)) return { text: "Found one: pdf-digest. It runs sealed, in a machine the chain verified.", face: "proof", card: "pdf-digest" };
  if (/verified|agent/.test(s)) return { text: "These agents ran their last calls in machines the chain verified. Their receipts are on HashScan.", face: "proof", agents: true };
  if (/subtitle|video/.test(s)) return { text: "Subtitles is ready. Press Run and I'll run it sealed, with no network.", face: "welcome", card: "subtitles" };
  if (/cost|price|pay|usdc/.test(s)) return { text: "Each skill sets its price per call, in USDC, paid with x402 on Hedera. You pay per call, nothing more.", face: "seal" };
  return { text: "I can find a skill, show the agents, or run one sealed. Try one of the chips.", face: "live" };
}
