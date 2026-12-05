// Le wallet du visiteur, sur la page Publish (5/12, JB : « une seule page avec la connexion du wallet, et le fait qu'il
// faut se connecter avec le wallet pour profiter de tout »). Un wallet EVM de navigateur (EIP-1193 : MetaMask, Rabby…)
// sur Hedera testnet (chaîne 296). La page Publish lit seulement l'adresse : elle ne demande aucune signature, n'envoie
// aucune transaction et ne garde rien (ni stockage, ni envoi à nos serveurs) ; « Disconnect » demande au wallet
// d'oublier le site (`forgetWallet`). Depuis le 5/12 au soir, le Chat peut aussi
// demander au wallet de signer les commandes des agents du visiteur (`sendCall`, plus bas) : chaque transaction passe
// par une carte de confirmation dans le chat, puis par la fenêtre du wallet lui-même ; rien n'est signé par nous. Le compte 0.0.x et l'association à l'USDC de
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

/**
 * Demande au wallet d'oublier ce site (`wallet_revokePermissions`, EIP-2255 : MetaMask le prend) ; true s'il l'a fait.
 * Un wallet qui ne le connaît pas garde son autorisation : la page le dit, et ne relit plus l'adresse d'elle-même.
 */
export async function forgetWallet(p: Eip1193): Promise<boolean> {
  try {
    await p.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] });
    return true;
  } catch {
    return false;
  }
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
 * recevoir l'USDC de Circle : associé au jeton, ou avec une place d'association automatique encore libre
 * (docs/creators.md § 2). `usdc` vaut null quand le mirror node n'a pas pu le dire (la page le dit, « Not read »).
 */
export type HederaAccount = { account: string | null; usdc: "associated" | "auto" | "missing" | null };

/** Au plus 10 pages de 100 relations de jetons : au-delà, la page dit « missing », le cas sûr (associer). */
const TOKEN_PAGES = 10;

/**
 * Les places d'association automatique déjà prises : le mirror node ne donne que le maximum
 * (`max_automatic_token_associations`), alors on compte les relations marquées `automatic_association`.
 * null si une lecture échoue ou s'il y a plus de pages que la limite.
 */
async function usedAutoSlots(account: string, f: FetchLike): Promise<number | null> {
  let url: string | null = `${MIRROR_NODE}/api/v1/accounts/${account}/tokens?limit=100`;
  let used = 0;
  for (let page = 0; url !== null; page++) {
    if (page === TOKEN_PAGES) return null;
    const r = await f(url);
    if (!r.ok) return null;
    const j = (await r.json()) as { tokens?: unknown; links?: { next?: unknown } };
    if (!Array.isArray(j.tokens)) return null;
    used += j.tokens.filter((t) => typeof t === "object" && t !== null && (t as { automatic_association?: unknown }).automatic_association === true).length;
    const next = j.links?.next;
    // le lien suivant reste sur le mirror node : un chemin de son API, jamais une autre origine
    url = typeof next === "string" && next.startsWith("/api/v1/") ? `${MIRROR_NODE}${next}` : null;
  }
  return used;
}

export async function readAccount(address: string, f: FetchLike): Promise<HederaAccount> {
  const a = address.toLowerCase();
  if (!ADDRESS.test(a)) return { account: null, usdc: null };
  const r = await f(`${MIRROR_NODE}/api/v1/accounts/${a}?transactions=false`);
  if (r.status === 404) return { account: null, usdc: null };
  if (!r.ok) throw new Error(`The mirror node answered ${r.status}.`);
  const j = (await r.json()) as { account?: unknown; max_automatic_token_associations?: unknown };
  const account = typeof j.account === "string" && ENTITY.test(j.account) ? j.account : null;
  if (!account) return { account: null, usdc: null };
  try {
    const t = await f(`${MIRROR_NODE}/api/v1/accounts/${account}/tokens?token.id=${USDC_TOKEN_ID}&limit=1`);
    if (!t.ok) return { account, usdc: null };
    const tokens = ((await t.json()) as { tokens?: unknown }).tokens;
    if (Array.isArray(tokens) && tokens.length > 0) return { account, usdc: "associated" };
    const slots = j.max_automatic_token_associations;
    if (slots === -1) return { account, usdc: "auto" };
    if (typeof slots !== "number" || slots <= 0) return { account, usdc: "missing" };
    // un maximum positif compte des places, pas des places libres : une place déjà prise ne recevra rien
    const used = await usedAutoSlots(account, f);
    return { account, usdc: used === null ? null : used < slots ? "auto" : "missing" };
  } catch {
    return { account, usdc: null };
  }
}

/** Une compétence du magasin, telle que `/api/skills` la donne, réduite à ce que la page montre. */
export type StoreSkill = {
  id: string; version: string; status: string; price: string; creatorAddress: string | null; creatorAccount: string | null; earned: string | null;
  /** Le créateur est-il hors de nos comptes : true, false, ou null tant que l'indexeur ne peut pas le dire (I12). */
  external: boolean | null;
};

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
    const external = typeof c.external === "boolean" ? c.external : null;
    out.push({ id, version, status, price, creatorAddress: addr, creatorAccount: acct, earned, external });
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

// ---------------------------------------------------------------- signer (le Chat : les agents du visiteur)

/** Un appel de contrat à faire signer par le wallet du visiteur. */
export type WalletCall = { to: string; data: `0x${string}` };
/** Ce qu'est devenue une transaction : envoyée et réussie, refusée par le contrat, ou sans reçu dans le temps donné. */
export type SentCall = { hash: string; status: "success" | "reverted" | "unknown"; link: string };

export const HASHSCAN_TX = "https://hashscan.io/testnet/transaction";

/** Le refus du visiteur dans son wallet (EIP-1193, code 4001). */
export const isUserRejection = (e: unknown): boolean => (e as { code?: unknown } | null)?.code === 4001;

/**
 * Fait signer un appel par le wallet du visiteur, sur Hedera testnet : passe d'abord le wallet sur la chaîne 296 s'il
 * est ailleurs (sa propre fenêtre), puis `eth_sendTransaction` (la fenêtre du wallet, où il voit et signe), puis attend
 * le reçu par le wallet (`eth_getTransactionReceipt`, `tries` lectures espacées de `waitMs`).
 */
export async function sendCall(p: Eip1193, from: string, call: WalletCall, o: { sleep?: (ms: number) => Promise<void>; tries?: number; waitMs?: number } = {}): Promise<SentCall> {
  if (!ADDRESS.test(from.toLowerCase()) || !ADDRESS.test(call.to.toLowerCase()) || !/^0x[0-9a-f]*$/i.test(call.data)) throw new Error("This call is not well formed: nothing was sent.");
  if (!onHedera(chainOf(await p.request({ method: "eth_chainId" })))) await switchToHedera(p);
  if (!onHedera(chainOf(await p.request({ method: "eth_chainId" })))) throw new Error("Your wallet is still on another network: nothing was sent.");
  const hash = await p.request({ method: "eth_sendTransaction", params: [{ from: from.toLowerCase(), to: call.to.toLowerCase(), data: call.data, value: "0x0", chainId: HEDERA_TESTNET_CHAIN_ID }] });
  if (typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new Error("The wallet gave no transaction hash.");
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const tries = o.tries ?? 20;
  let status: SentCall["status"] = "unknown";
  for (let i = 0; i < tries; i++) {
    let r: unknown = null;
    try { r = await p.request({ method: "eth_getTransactionReceipt", params: [hash] }); } catch { r = null; }
    const st = typeof r === "object" && r !== null ? (r as { status?: unknown }).status : undefined;
    if (st === "0x1" || st === 1 || st === "0x01") { status = "success"; break; }
    if (st === "0x0" || st === 0 || st === "0x00") { status = "reverted"; break; }
    await sleep(o.waitMs ?? 1500);
  }
  return { hash, status, link: `${HASHSCAN_TX}/${hash}` };
}

/** `eth_call` par le wallet (une lecture, rien n'est signé) ; null si le wallet ne répond pas. */
export async function walletRead(p: Eip1193, to: string, data: `0x${string}`): Promise<string | null> {
  try {
    const r = await p.request({ method: "eth_call", params: [{ to: to.toLowerCase(), data }, "latest"] });
    return typeof r === "string" && /^0x[0-9a-fA-F]*$/.test(r) ? r : null;
  } catch {
    return null;
  }
}
