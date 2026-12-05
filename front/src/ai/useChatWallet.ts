// Le wallet du visiteur dans le chat (5/12 au soir) : la même connexion que la page Publish (src/lib/wallet.ts), en
// compact dans la tête de la page. Connecter ne fait que lire l'adresse et le compte 0.0.x (le mirror node) ; les seules
// signatures sont celles des commandes des agents du visiteur, chacune après sa carte dans le chat. Rien n'est gardé.
import { useCallback, useEffect, useRef, useState } from "react";
import { connectWallet, findWallet, knownWallet, onHedera, readAccount, switchToHedera, type Eip1193 } from "@/lib/wallet";

export type ChatWalletView =
  | { state: "none" }
  | { state: "idle" }
  | { state: "connecting" }
  | { state: "error"; message: string }
  | { state: "wrong-chain"; address: string }
  | { state: "connected"; address: string; account: string | null; reading: boolean };

export const walletMessage = (e: unknown): string => {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === 4001) return "You declined in your wallet.";
  if (code === -32002) return "Your wallet already has a request open: look at its window.";
  return e instanceof Error && e.message ? e.message.slice(0, 160) : "The wallet did not answer.";
};

export function useChatWallet() {
  const provider = useRef<Eip1193 | null>(typeof window === "undefined" ? null : findWallet(window));
  const [view, setView] = useState<ChatWalletView>(() => (provider.current ? { state: "idle" } : { state: "none" }));
  const viewRef = useRef(view);
  viewRef.current = view;
  const generation = useRef(0);

  const show = useCallback(async (address: string, chainId: string) => {
    const g = ++generation.current;
    if (!onHedera(chainId)) { setView({ state: "wrong-chain", address }); return; }
    setView({ state: "connected", address, account: null, reading: true });
    let account: string | null = null;
    try { account = (await readAccount(address, (u) => fetch(u))).account; } catch { account = null; }
    if (g === generation.current) setView({ state: "connected", address, account, reading: false });
  }, []);

  useEffect(() => {
    const p = provider.current;
    if (!p) return;
    let alive = true;
    knownWallet(p).then((c) => { if (alive && c) void show(c.address, c.chainId); }).catch(() => {});
    const onAccounts = (...args: unknown[]) => {
      const a = Array.isArray(args[0]) ? args[0][0] : null;
      if (typeof a !== "string") { generation.current++; setView({ state: "idle" }); return; }
      void p.request({ method: "eth_chainId" }).then((id) => show(a.toLowerCase(), String(id))).catch(() => {});
    };
    const onChain = () => { void knownWallet(p).then((c) => { if (c) void show(c.address, c.chainId); }).catch(() => {}); };
    p.on?.("accountsChanged", onAccounts);
    p.on?.("chainChanged", onChain);
    return () => { alive = false; p.removeListener?.("accountsChanged", onAccounts); p.removeListener?.("chainChanged", onChain); };
  }, [show]);

  const connect = async () => {
    const p = provider.current;
    if (!p) { setView({ state: "none" }); return; }
    setView({ state: "connecting" });
    try {
      const c = await connectWallet(p);
      await show(c.address, c.chainId);
    } catch (e) { setView({ state: "error", message: walletMessage(e) }); }
  };
  const switchChain = async () => {
    const p = provider.current;
    if (!p) return;
    try {
      await switchToHedera(p);
      const c = await knownWallet(p);
      if (c) await show(c.address, c.chainId);
    } catch (e) { setView({ state: "error", message: walletMessage(e) }); }
  };
  const disconnect = () => { generation.current++; setView({ state: "idle" }); };
  /** Le wallet connecté sur Hedera, tel qu'il est maintenant (les outils du chat le lisent au moment de l'appel). */
  const current = () => {
    const v = viewRef.current;
    return v.state === "connected" ? { address: v.address, account: v.account } : null;
  };
  return { view, connect, switchChain, disconnect, current, provider: () => provider.current };
}
