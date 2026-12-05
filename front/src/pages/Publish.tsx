// La page Publish (5/12, JB : « une seule page avec la connexion du wallet » ; « une page publish où il y a “publish a
// skill” et “publish an agent”, les deux »). Mêmes verrous que la page Technologie : l'eau tramée, la navigation
// partagée, les titres en pixels, les panneaux de verre. Le wallet ne sert qu'à lire : son adresse, son compte sur le
// mirror node, ses compétences (/api/skills) et ses agents (/api/fleet) ; il ne signe rien ici (src/lib/wallet.ts).
// L'onglet suit l'ancre de l'adresse : /publish#agent ouvre « Publish an agent » ; une autre ancre (le lien d'évitement,
// #pb-main) ne change pas d'onglet. « Disconnect » tient : la page ne relit plus le wallet d'elle-même tant qu'on
// n'appuie pas sur « Connect wallet », et demande au wallet d'oublier le site (sinon, un rechargement le montre de
// nouveau, et la page le dit).
import { useCallback, useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { startClock } from "@/lib/clock";
import { prefersReduced } from "@/lib/utils";
import { startWater } from "@/components/Water";
import { SiteNav } from "@/components/SiteNav";
import { startPixelTitles } from "@/components/PixelTitle";
import { PublishBody, isTabHash, tabOfHash, templatesOf, type PublishTab, type Template, type WalletView } from "@/components/publish/PublishBody";
import { connectWallet, countAgents, findWallet, forgetWallet, knownWallet, onHedera, parseStore, readAccount, skillsOf, switchToHedera, type Eip1193, type StoreSkill } from "@/lib/wallet";

declare global { interface Window { __frontReady?: boolean } }


/** Relire le compte quand une lecture du mirror node a échoué (toutes les 30 s, page visible). */
const RETRY_MS = 30_000;

const message = (e: unknown): string => {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === 4001) return "You declined in your wallet. Nothing was shared.";
  if (code === -32002) return "Your wallet already has a request open: look at its window.";
  return e instanceof Error && e.message ? e.message : "The wallet did not answer.";
};

export default function Publish() {
  const waterCv = useRef<HTMLCanvasElement>(null);
  const [tab, setTab] = useState<PublishTab>(() => tabOfHash(location.hash));
  const [wallet, setWallet] = useState<WalletView>(() => (findWallet(window) ? { state: "idle" } : { state: "none" }));
  const [store, setStore] = useState<StoreSkill[] | null>(null);
  const [storeFailed, setStoreFailed] = useState(false);
  const [templates, setTemplates] = useState<Template[] | null>(null);
  const provider = useRef<Eip1193 | null>(findWallet(window));
  const storeRef = useRef<StoreSkill[] | null>(null);
  const generation = useRef(0);
  // « Disconnect » : plus aucune relecture du wallet d'elle-même (événements, retour sur la page) avant « Connect wallet »
  const off = useRef(false);

  useEffect(() => {
    startClock();
    const w = waterCv.current && new URLSearchParams(location.search).get("gl") !== "0" ? startWater(waterCv.current, { reduced: prefersReduced() }) : null;
    if (!w) document.documentElement.dataset.nowater = "1";
    const tick = () => w?.frame();
    gsap.ticker.add(tick);
    document.documentElement.dataset.phase = "proof";
    let stopPx = () => {};
    document.fonts.ready.then(() => { stopPx = startPixelTitles(); window.setTimeout(() => (window.__frontReady = true), 300); });
    const onHash = () => { if (isTabHash(location.hash)) setTab(tabOfHash(location.hash)); };
    window.addEventListener("hashchange", onHash);
    return () => { gsap.ticker.remove(tick); w?.dispose(); stopPx(); window.removeEventListener("hashchange", onHash); };
  }, []);

  // le magasin et les modèles d'agents, relus toutes les 30 s ; une lecture qui échoue le dit, sans rien inventer
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const r = await fetch("/api/skills");
        if (!r.ok) throw new Error(String(r.status));
        const s = parseStore(await r.json());
        if (alive) { storeRef.current = s; setStore(s); setStoreFailed(false); }
      } catch { if (alive && storeRef.current === null) setStoreFailed(true); }
      try {
        const r = await fetch("/api/templates");
        if (!r.ok) throw new Error(String(r.status));
        const t = templatesOf(await r.json());
        if (alive) setTemplates(t);
      } catch { /* la ligne des modèles dit « not read » */ }
    };
    void load();
    const id = window.setInterval(() => { if (!document.hidden) void load(); }, 30_000);
    return () => { alive = false; window.clearInterval(id); };
  }, []);

  // un wallet connecté : son compte sur Hedera, ses compétences, ses agents (chaque lecture remplace la précédente)
  // `again` : une relecture après un échec, qui garde l'affichage en place jusqu'à la réponse
  const show = useCallback(async (address: string, chainId: string, again = false) => {
    const g = ++generation.current;
    if (!onHedera(chainId)) { setWallet({ state: "wrong-chain", address }); return; }
    if (!again) setWallet({ state: "connected", address, account: null, accountFailed: false, skills: storeRef.current ? skillsOf(storeRef.current, address) : null, agents: null });
    let account = null;
    let failed = false;
    try { account = await readAccount(address, (u) => fetch(u)); } catch { failed = true; }
    const agents = account?.account ? await countAgents(account.account, (u) => fetch(u)) : null;
    if (g !== generation.current) return;
    setWallet({ state: "connected", address, account, accountFailed: failed, skills: storeRef.current ? skillsOf(storeRef.current, address) : null, agents });
  }, []);

  // les compétences du wallet suivent le magasin quand il arrive après la connexion
  useEffect(() => {
    if (!store) return;
    setWallet((w) => (w.state === "connected" ? { ...w, skills: skillsOf(store, w.address) } : w));
  }, [store]);

  // une lecture du compte qui a échoué (le mirror node, ou ses jetons) est refaite toutes les 30 s, sans rien inventer
  const unread = wallet.state === "connected" && (wallet.accountFailed || (wallet.account?.account != null && wallet.account.usdc === null));
  const unreadAddress = wallet.state === "connected" ? wallet.address : null;
  useEffect(() => {
    if (!unread || !unreadAddress) return;
    const id = window.setInterval(() => {
      const p = provider.current;
      if (!p || off.current || document.hidden) return;
      void p.request({ method: "eth_chainId" }).then((c) => { if (!off.current) return show(unreadAddress, String(c).toLowerCase(), true); }).catch(() => {});
    }, RETRY_MS);
    return () => window.clearInterval(id);
  }, [unread, unreadAddress, show]);

  // un wallet déjà autorisé pour ce site revient sans fenêtre ; ses changements de compte ou de chaîne sont suivis
  useEffect(() => {
    const p = provider.current;
    if (!p) return;
    let alive = true;
    knownWallet(p).then((c) => { if (alive && c && !off.current) void show(c.address, c.chainId); }).catch(() => {});
    const onAccounts = (...args: unknown[]) => {
      if (off.current) return;
      const a = Array.isArray(args[0]) ? args[0][0] : null;
      if (typeof a !== "string") { generation.current++; setWallet({ state: "idle" }); return; }
      void p.request({ method: "eth_chainId" }).then((id) => { if (!off.current) return show(a.toLowerCase(), String(id).toLowerCase()); }).catch(() => {});
    };
    const onChain = () => { if (!off.current) void knownWallet(p).then((c) => { if (c && !off.current) void show(c.address, c.chainId); }).catch(() => {}); };
    p.on?.("accountsChanged", onAccounts);
    p.on?.("chainChanged", onChain);
    return () => { alive = false; p.removeListener?.("accountsChanged", onAccounts); p.removeListener?.("chainChanged", onChain); };
  }, [show]);

  const connect = async () => {
    const p = provider.current;
    if (!p) { setWallet({ state: "none" }); return; }
    off.current = false;
    setWallet({ state: "connecting" });
    try {
      const c = await connectWallet(p);
      await show(c.address, c.chainId);
    } catch (e) { setWallet({ state: "error", message: message(e) }); }
  };
  const switchChain = async () => {
    const p = provider.current;
    if (!p) return;
    try {
      await switchToHedera(p);
      const c = await knownWallet(p);
      if (c) await show(c.address, c.chainId);
    } catch (e) {
      // l'adresse est déjà partagée : un refus de changer de réseau laisse le wallet connecté, sur l'autre réseau
      const c = await knownWallet(p).catch(() => null);
      const note = (e as { code?: unknown } | null)?.code === 4001 ? "You declined the network switch: still connected, on another network." : message(e);
      if (c && !onHedera(c.chainId)) { generation.current++; setWallet({ state: "wrong-chain", address: c.address, note }); }
      else if (c) await show(c.address, c.chainId);
      else setWallet({ state: "error", message: note });
    }
  };
  const disconnect = async () => {
    off.current = true;
    generation.current++;
    setWallet({ state: "idle" });
    const p = provider.current;
    const forgotten = p ? await forgetWallet(p) : false;
    if (off.current) setWallet({ state: "idle", note: forgotten ? "Disconnected: your wallet no longer allows this site." : "Disconnected here. Your wallet still allows this site until you remove it in the wallet, so reloading the page shows it again." });
  };
  const changeTab = (t: PublishTab) => {
    setTab(t);
    history.replaceState(null, "", t === "agent" ? "#agent" : `${location.pathname}${location.search}`);
  };

  return (
    <div className="page tech-page pb-page">
      <canvas ref={waterCv} className="water" aria-hidden="true" />
      <a className="skip" href="#pb-main">Skip to the content</a>
      <SiteNav page="publish" />
      <main id="pb-main" className="tk pb">
        <PublishBody tab={tab} onTab={changeTab} wallet={wallet} onConnect={connect} onSwitch={switchChain} onDisconnect={disconnect} store={store} storeFailed={storeFailed} templates={templates} />
      </main>
    </div>
  );
}
