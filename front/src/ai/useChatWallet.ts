// Le wallet du visiteur dans le chat (5/12 au soir) : la même connexion que la page Publish (src/lib/wallet.ts), en
// compact dans la tête de la page. Connecter ne fait que lire l'adresse et le compte 0.0.x (le mirror node) ; les seules
// signatures sont celles des commandes des agents du visiteur, chacune après sa carte dans le chat.
// - « Disconnect » tient : tant que le visiteur ne reclique pas sur Connect, un changement de compte ou de réseau dans
//   le wallet ne reconnecte rien, et un rechargement de l'onglet non plus (un drapeau dans `sessionStorage`, rien d'autre).
// - Une lecture du compte qui échoue n'est pas « aucun compte » : la puce le dit et offre Retry ; les outils aussi.
// - Sur un autre réseau, le wallet reste connu (adresse et compte) : la puce offre de passer sur Hedera testnet, et les
//   outils le disent au lieu de « pas de wallet ».
// La logique est un contrôleur sans React (`createChatWallet`, testé avec un faux wallet : test/chatcode.test.tsx) ;
// le crochet ne fait que le brancher sur l'état de la page.
import { useEffect, useRef, useState } from "react";
import { connectWallet, findWallet, knownWallet, onHedera, readAccount, switchToHedera, type Eip1193 } from "@/lib/wallet";
import { BRAND } from "@/lib/brand";
import type { ChatWallet } from "@/ai/agents";

type Known = { address: string; account: string | null; reading: boolean; accountFailed: boolean };
export type ChatWalletView =
  | { state: "none" }
  | { state: "idle" }
  | { state: "connecting" }
  | { state: "error"; message: string }
  | ({ state: "wrong-chain" } & Known)
  | ({ state: "connected" } & Known);

/** La clé de `sessionStorage` du « Disconnect » du visiteur (le nom technique, comme les autres clés du site). */
export const WALLET_OFF_KEY = `${BRAND.name}-chat-wallet-off`;
export type FlagStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const session = (): FlagStore | null => {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
};

export const walletMessage = (e: unknown): string => {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === 4001) return "You declined in your wallet.";
  if (code === -32002) return "Your wallet already has a request open: look at its window.";
  return e instanceof Error && e.message ? e.message.slice(0, 160) : "The wallet did not answer.";
};

/** Ce que les outils du chat lisent du wallet : connu (connecté ou sur un autre réseau), ou null. */
export function chatWalletOf(v: ChatWalletView): ChatWallet | null {
  if (v.state !== "connected" && v.state !== "wrong-chain") return null;
  return { address: v.address, account: v.account, ...(v.reading ? { reading: true } : {}), ...(v.accountFailed ? { accountFailed: true } : {}), ...(v.state === "wrong-chain" ? { wrongChain: true } : {}) };
}

/** Le wallet du chat, sans React : `onView` reçoit chaque état ; `start` branche les événements du wallet. */
export function createChatWallet(o: { provider: Eip1193 | null; store: FlagStore | null; fetchFn: (u: string) => Promise<Response>; onView: (v: ChatWalletView) => void }) {
  const p = o.provider;
  let view: ChatWalletView = p ? { state: "idle" } : { state: "none" };
  let off = (() => { try { return o.store?.getItem(WALLET_OFF_KEY) === "1"; } catch { return false; } })();
  let generation = 0;
  const set = (v: ChatWalletView) => { view = v; o.onView(v); };
  const setOff = (v: boolean) => {
    off = v;
    try { if (v) o.store?.setItem(WALLET_OFF_KEY, "1"); else o.store?.removeItem(WALLET_OFF_KEY); } catch { /* le choix dure la page */ }
  };
  const show = async (address: string, chainId: string) => {
    const g = ++generation;
    const state = onHedera(chainId) ? ("connected" as const) : ("wrong-chain" as const);
    set({ state, address, account: null, reading: true, accountFailed: false });
    let account: string | null = null;
    let failed = false;
    try { account = (await readAccount(address, o.fetchFn)).account; } catch { failed = true; }
    if (g === generation && !off) set({ state, address, account, reading: false, accountFailed: failed });
  };
  const onAccounts = (...args: unknown[]) => {
    if (off || !p) return;
    const a = Array.isArray(args[0]) ? args[0][0] : null;
    if (typeof a !== "string") { generation++; set({ state: "idle" }); return; }
    void p.request({ method: "eth_chainId" }).then((id) => { if (!off) return show(a.toLowerCase(), String(id)); }).catch(() => {});
  };
  const onChain = () => {
    if (off || !p) return;
    void knownWallet(p).then((c) => { if (c && !off) return show(c.address, c.chainId); }).catch(() => {});
  };
  return {
    view: () => view,
    /** Le wallet déjà autorisé (sans fenêtre), puis les événements ; rend de quoi les débrancher. */
    start(): () => void {
      if (!p) return () => {};
      let alive = true;
      if (!off) void knownWallet(p).then((c) => { if (alive && c && !off) return show(c.address, c.chainId); }).catch(() => {});
      p.on?.("accountsChanged", onAccounts);
      p.on?.("chainChanged", onChain);
      return () => { alive = false; p.removeListener?.("accountsChanged", onAccounts); p.removeListener?.("chainChanged", onChain); };
    },
    async connect() {
      if (!p) { set({ state: "none" }); return; }
      setOff(false);
      set({ state: "connecting" });
      try {
        const c = await connectWallet(p);
        await show(c.address, c.chainId);
      } catch (e) { set({ state: "error", message: walletMessage(e) }); }
    },
    async switchChain() {
      if (!p) return;
      setOff(false);
      try {
        await switchToHedera(p);
        const c = await knownWallet(p);
        if (c) await show(c.address, c.chainId);
      } catch (e) { set({ state: "error", message: walletMessage(e) }); }
    },
    /** Relit le compte (après une lecture du mirror node qui a échoué). */
    async retry() {
      if (!p || off) return;
      const c = await knownWallet(p).catch(() => null);
      if (c) await show(c.address, c.chainId);
    },
    disconnect() { setOff(true); generation++; set({ state: "idle" }); },
    /** Le wallet tel qu'il est maintenant (les outils du chat le lisent au moment de l'appel). */
    current: () => chatWalletOf(view),
    provider: () => p,
  };
}

export function useChatWallet() {
  const [view, setView] = useState<ChatWalletView>(() => (typeof window !== "undefined" && findWallet(window) ? { state: "idle" } : { state: "none" }));
  const ctl = useRef<ReturnType<typeof createChatWallet> | null>(null);
  if (ctl.current === null) {
    ctl.current = createChatWallet({ provider: typeof window === "undefined" ? null : findWallet(window), store: session(), fetchFn: (u) => fetch(u), onView: setView });
  }
  const c = ctl.current;
  useEffect(() => { setView(c.view()); return c.start(); }, [c]);
  return { view, connect: c.connect, switchChain: c.switchChain, retry: c.retry, disconnect: c.disconnect, current: c.current, provider: c.provider };
}
