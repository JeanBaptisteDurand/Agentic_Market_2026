// Le wallet du visiteur, sur la page Publish (5/12, JB : « une seule page avec la connexion du wallet, et le fait qu'il
// faut se connecter avec le wallet pour profiter de tout »). Un wallet EVM de navigateur (EIP-1193 : MetaMask, Rabby…)
// sur Hedera testnet (chaîne 296). La page lit seulement l'adresse : elle ne demande aucune signature, n'envoie aucune
// transaction et ne garde rien (ni stockage, ni envoi à nos serveurs). Le compte 0.0.x et l'association à l'USDC de
// Circle sont lus sur le mirror node public de Hedera, la seule origine de plus dans la politique du site (web/csp.ts).
// Aucun accès au navigateur au chargement du module : les tests l'appellent avec un faux wallet et un faux fetch.

/** Le fournisseur d'un wallet de navigateur (EIP-1193), réduit à ce que la page appelle. */
export type Eip1193 = {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
  on?(event: string, listener: (...args: unknown[]) => void): void;
  removeListener?(event: string, listener: (...args: unknown[]) => void): void;
};

/** Hedera testnet pour un wallet EVM : chaîne 296, le relais public Hashio, HashScan. */
export const HEDERA_TESTNET_CHAIN_ID = "0x128";
export const HEDERA_TESTNET_PARAMS = {
  chainId: HEDERA_TESTNET_CHAIN_ID,
  chainName: "Hedera Testnet",
  nativeCurrency: { name: "HBAR", symbol: "HBAR", decimals: 18 },
  rpcUrls: ["https://testnet.hashio.io/api"],
  blockExplorerUrls: ["https://hashscan.io/testnet"],
} as const;
/** Le mirror node public de testnet (le même que `HEDERA_TESTNET.mirrorNodeUrl` du sdk ; un test le vérifie). */
export const MIRROR_NODE = "https://testnet.mirrornode.hedera.com";
/** L'USDC de Circle sur testnet : la monnaie de chaque paiement et de chaque part de créateur. */
export const USDC_TOKEN_ID = "0.0.429274";

const ADDRESS = /^0x[0-9a-f]{40}$/;
const ENTITY = /^0\.0\.\d{1,12}$/;

/** Le wallet de la page, s'il y en a un (`window.ethereum`). */
export function findWallet(host: unknown): Eip1193 | null {
  const eth = typeof host === "object" && host !== null ? (host as { ethereum?: unknown }).ethereum : undefined;
  return typeof eth === "object" && eth !== null && typeof (eth as Eip1193).request === "function" ? (eth as Eip1193) : null;
}

export type Connected = { address: string; chainId: string };

const addressOf = (accounts: unknown): string | null => {
  const a = Array.isArray(accounts) ? accounts[0] : null;
  return typeof a === "string" && ADDRESS.test(a.toLowerCase()) ? a.toLowerCase() : null;
};
const chainOf = (id: unknown): string => (typeof id === "string" ? id.toLowerCase() : "");

/** Demande l'adresse au wallet (sa fenêtre de connexion), puis la chaîne où il est. */
export async function connectWallet(p: Eip1193): Promise<Connected> {
  const address = addressOf(await p.request({ method: "eth_requestAccounts" }));
  if (!address) throw new Error("The wallet gave no address.");
  return { address, chainId: chainOf(await p.request({ method: "eth_chainId" })) };
}

/** L'adresse déjà autorisée pour ce site, sans fenêtre (`eth_accounts`), ou null. */
export async function knownWallet(p: Eip1193): Promise<Connected | null> {
  const address = addressOf(await p.request({ method: "eth_accounts" }));
  return address ? { address, chainId: chainOf(await p.request({ method: "eth_chainId" })) } : null;
}

export const onHedera = (chainId: string): boolean => chainId.toLowerCase() === HEDERA_TESTNET_CHAIN_ID;

/** Demande au wallet de passer sur Hedera testnet ; s'il ne la connaît pas (erreur 4902), il la propose d'abord. */
export async function switchToHedera(p: Eip1193): Promise<void> {
  try {
    await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId: HEDERA_TESTNET_CHAIN_ID }] });
  } catch (e) {
    if ((e as { code?: unknown } | null)?.code !== 4902) throw e;
    await p.request({ method: "wallet_addEthereumChain", params: [HEDERA_TESTNET_PARAMS] });
  }
}

export type FetchLike = (url: string) => Promise<Response>;

/**
 * Ce que Hedera sait de l'adresse : son compte 0.0.x (null si aucun compte n'a cette adresse), et si ce compte peut
 * recevoir l'USDC de Circle : associé au jeton, ou avec des places d'association automatique (docs/creators.md § 2).
 */
export type HederaAccount = { account: string | null; usdc: "associated" | "auto" | "missing" | null };

export async function readAccount(address: string, f: FetchLike): Promise<HederaAccount> {
  const a = address.toLowerCase();
  if (!ADDRESS.test(a)) return { account: null, usdc: null };
  const r = await f(`${MIRROR_NODE}/api/v1/accounts/${a}?transactions=false`);
  if (r.status === 404) return { account: null, usdc: null };
  if (!r.ok) throw new Error(`The mirror node answered ${r.status}.`);
  const j = (await r.json()) as { account?: unknown; max_automatic_token_associations?: unknown };
  const account = typeof j.account === "string" && ENTITY.test(j.account) ? j.account : null;
  if (!account) return { account: null, usdc: null };
  const t = await f(`${MIRROR_NODE}/api/v1/accounts/${account}/tokens?token.id=${USDC_TOKEN_ID}&limit=1`);
  if (!t.ok) return { account, usdc: null };
  const tokens = ((await t.json()) as { tokens?: unknown }).tokens;
  if (Array.isArray(tokens) && tokens.length > 0) return { account, usdc: "associated" };
  const slots = j.max_automatic_token_associations;
  return { account, usdc: typeof slots === "number" && (slots === -1 || slots > 0) ? "auto" : "missing" };
}

/** Une compétence du magasin, telle que `/api/skills` la donne, réduite à ce que la page montre. */
export type StoreSkill = { id: string; version: string; status: string; price: string; creatorAddress: string | null; creatorAccount: string | null; earned: string | null };

/** Les compétences de SkillRegistry, lues dans `/api/skills` ; une entrée mal formée est ignorée, jamais inventée. */
export function parseStore(json: unknown): StoreSkill[] {
  const list = typeof json === "object" && json !== null ? (json as { skills?: unknown }).skills : null;
  if (!Array.isArray(list)) throw new Error("skills: expected a list");
  const out: StoreSkill[] = [];
  for (const s of list) {
    if (typeof s !== "object" || s === null) continue;
    const { id, version, status, price, creator, creatorEarnings } = s as Record<string, unknown>;
    if (typeof id !== "string" || typeof version !== "string" || typeof status !== "string" || typeof price !== "string") continue;
    const c = typeof creator === "object" && creator !== null ? (creator as Record<string, unknown>) : {};
    const addr = typeof c.address === "string" && ADDRESS.test(c.address.toLowerCase()) ? c.address.toLowerCase() : null;
    const acct = typeof c.account === "string" && ENTITY.test(c.account) ? c.account : null;
    const earned = typeof creatorEarnings === "string" && /^\d+(\.\d+)?$/.test(creatorEarnings) ? creatorEarnings : null;
    out.push({ id, version, status, price, creatorAddress: addr, creatorAccount: acct, earned });
  }
  return out;
}

/** Les compétences publiées par ce wallet : son adresse est celle qui a signé `SkillRegistry.publish`. */
export const skillsOf = (store: readonly StoreSkill[], address: string): StoreSkill[] => store.filter((s) => s.creatorAddress === address.toLowerCase());

/** Le nombre d'agents en ligne d'un propriétaire (`/api/fleet?owner=0.0.x`), ou null si la lecture échoue. */
export async function countAgents(account: string, f: FetchLike): Promise<number | null> {
  if (!ENTITY.test(account)) return null;
  try {
    const r = await f(`/api/fleet?owner=${account}`);
    if (!r.ok) return null;
    const agents = ((await r.json()) as { agents?: unknown }).agents;
    return Array.isArray(agents) ? agents.length : null;
  } catch {
    return null;
  }
}

export const shortAddress = (a: string): string => `${a.slice(0, 6)}…${a.slice(-4)}`;
