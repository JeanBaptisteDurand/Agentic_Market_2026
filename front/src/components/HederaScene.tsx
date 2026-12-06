// « Built for Hedera » (2026-12-05, retour 1 de l'owner sur main) : sous la démo, les mêmes verrous qu'elle (défilement
// par pas, Sealy qui commente dans sa bulle, compteur et points), deux panneaux de schéma à la norme de schéma
// (design/refs/schemas.md : grille de 8, un objet animé par pas, les pas passés à 45 %, logos, une légende).
// Panneau 1 : un agent en ligne sur Hedera (README § 5 « Online agents under rules », « Hedera services used »).
// Panneau 2 : comment il vit dans notre installateur et notre site (README « How to try it », packages/claude-plugin/
// skills/*/SKILL.md). Rien qui ne soit dans ces textes ; les preuves (coffre, journal, admission de l'hôte, fabrique de
// coffres) sont lues dans l'indexeur (src/data/hedera.ts), jamais écrites ici.
// Mouvement réduit : les deux schémas complets, empilés, avec leurs phrases. Sans WebGL : Sealy en image (Seal.tsx).
import { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { prefersReduced } from "@/lib/utils";
import { Logo } from "@/components/Logo";
import { Chip, Legend, Pill, Rack } from "@/components/schema/kit";
import { readHedera, type HederaProofs } from "@/data/hedera";
import { DEMO } from "@/data/api";
import { INSTALLER_URL } from "@/lib/brand";
import { sfx } from "@/lib/sound";
import { clampStep, KEY_OWNERS, slideControl } from "@/lib/slides";
import { bubbleFloor, SlideArrows } from "@/components/SlideArrows";

gsap.registerPlugin(ScrollTrigger);

type Step = { label: string; say: string; face: string };
/** Les pas : l'étiquette courte et ce que dit Sealy. Panneau 1 : 0 à 5 ; panneau 2 : 6 à 10. */
export const HEDERA_STEPS: Step[] = [
  { label: "One sentence, then you confirm", say: "Describe your agent in one sentence. fleet_plan writes a draft, and nothing is signed until you confirm it.", face: "welcome" },
  { label: "Its key is born in the fleet host", say: "The agent's key is born inside the fleet host, a sealed machine that Hedera admitted.", face: "seal" },
  { label: "It spends through your vault", say: "It spends from your own account, through your AgentVault, which holds no money. Two HIP-336 allowances cap it per token and per day.", face: "proof" },
  { label: "Swaps above a floor on chain", say: "It swaps on SaucerSwap V1 or V2, never under the price floor written on chain.", face: "live" },
  { label: "Every decision on HCS", say: "Each decision and its reason goes to its HCS journal. Anything outside your rules, the vault refuses.", face: "proof" },
  { label: "Stop it without the enclave", say: "You can stop it and cut its budget from your own wallet, without the enclave.", face: "seal" },
  { label: "One line installs it", say: "One line installs Sealy for OpenCode or Claude Code.", face: "welcome" },
  { label: "init checks Hedera", say: "init makes two wallets, takes the demo credit, finds the machines and checks the gateway on Hedera.", face: "proof" },
  { label: "Two skills, the fleet tools", say: "In Claude Code, two skills drive the fleet tools: launch-online-agent and manage-online-agents.", face: "live" },
  { label: "A dialog before any spend", say: "Every fleet spend opens a dialog with a mandatory field. The vault and the network cap it anyway.", face: "seal" },
  { label: "Read it on our site", say: "Then check each agent and each machine on the Agents and Proofs pages.", face: "proof" },
];
const P1 = 6; // pas du premier panneau
const PANELS = ["On Hedera", "In your assistant"];
// le temps du schéma : panneau 1 de 0 à 6, glissement de 6 à 7, panneau 2 de 7 à 12. 6/12 (testeurs : « très long à
// défiler ») : la page passe la partie en un seul arrêt ; les onze pas se parcourent avec les flèches (Back, Next, ← et
// →), chacun joue son animation, les paquets tournent en boucle. La course passe de 900 à 100svh.
const TOTAL = 12;
const tOfStep = (i: number) => (i < P1 ? i : i + 1);

/** Un paquet qui suit son trajet (en unités du viewBox) au pas i. */
const Pk = ({ i, role, path }: { i: number; role: string; path: number[][] }) => <rect className={`pk pk-${role} hp${i}`} width="10" height="10" opacity="0" data-path={JSON.stringify(path)} />;

// ------------------------------------------------------------------------------------------------- panneau 1, bureau
function HederaAgent() {
  const R = { x: 456, y: 64, w: 240, h: 216 };
  return (
    <svg className="schema schema-desk hb-svg" viewBox="0 0 1152 616" role="img"
      aria-label="An online agent on Hedera. You describe it in one sentence, fleet_plan writes a draft, and you confirm it. Its key is born in the fleet host, a sealed machine Hedera admitted. It spends from your account through your AgentVault, which holds no money, within two HIP-336 allowances capped per token and per day. It swaps on SaucerSwap V1 or V2 above a price floor on chain. Each decision goes to its HCS journal, and the vault refuses anything outside the rules. You can stop it and cut its budget without the enclave.">
      <rect x="0" y="0" width="1152" height="616" rx="8" className="plate" />
      {Array.from({ length: 90 }, (_, i) => <rect key={i} x={24 + i * 12} y="487" width="2" height="2" className="ground" />)}
      {/* les objets posés */}
      <g className="hs0">
        <rect x="48" y="96" width="192" height="120" rx="4" className="obj" />
        <rect x="60" y="108" width="168" height="96" rx="2" className="obj-in" />
        <rect x="76" y="128" width="120" height="8" rx="2" className="code-line-s" />
        <rect x="76" y="148" width="88" height="8" rx="2" className="code-line-s" />
        <rect x="76" y="168" width="104" height="8" rx="2" className="code-line-s" />
        <path d="M24 240 H264 L240 216 H48 Z" className="obj" />
        <text x="144" y="272" className="node">You</text>
        <text x="144" y="296" className="tiny">one sentence</text>
        <rect x="48" y="360" width="192" height="104" rx="4" className="obj" />
        <Logo name="usdc" x="68" y="376" w="32" h="32" />
        <text x="112" y="398" className="tdx">USDC</text>
        <Logo name="hedera" x="68" y="420" w="32" h="32" />
        <text x="112" y="442" className="tdx">HBAR</text>
        <text x="144" y="508" className="node">Your account</text>
        <text x="144" y="532" className="tiny">your money stays here</text>
        <g className="h-rack">
          <Rack {...R} uy={[80]} uh={56} pad={16} />
          <Chip x={R.x + 72} cy={108} size={40} />
          <rect x={R.x + 16} y="148" width={R.w - 32} height="116" rx="2" className="window" />
          <text x={R.x + R.w / 2} y="300" className="node">Fleet host</text>
          <text x={R.x + R.w / 2} y="322" className="tiny">Intel TDX machine</text>
        </g>
        <rect x="456" y="376" width="240" height="88" rx="4" className="obj" />
        <circle cx="508" cy="420" r="24" className="obj-in" />
        <path d="M508 404 V436 M492 420 H524" className="detail" />
        <text x="548" y="426" className="tdx">AgentVault</text>
        <text x="576" y="508" className="node">AgentVault</text>
        <text x="576" y="532" className="tiny">holds no money</text>
        <circle cx="1008" cy="88" r="36" className="obj" />
        <Logo name="hedera" x="984" y="64" w="48" h="48" />
        <text x="1008" y="152" className="node">Hedera</text>
        <rect x="912" y="216" width="192" height="80" rx="4" className="obj" />
        {[0, 1, 2].map((k) => <line key={k} x1="928" y1={236 + k * 20} x2={k === 1 ? 1048 : 1088} y2={236 + k * 20} className="detail" />)}
        <text x="1008" y="320" className="node">HCS journal</text>
        <rect x="912" y="376" width="192" height="88" rx="4" className="obj" />
        <text x="1008" y="416" className="tdx-c">V1</text>
        <text x="1008" y="444" className="tdx-c">V2</text>
        <text x="1008" y="508" className="node">SaucerSwap</text>
      </g>
      {/* 1. une phrase, un brouillon, ta confirmation */}
      <g className="hk hs1">
        <path d="M240 152 H456" className="ln-code" />
        <Pill x={348} y={152} text="fleet_plan" role="code" />
        <g className="pop"><rect x="272" y="184" width="160" height="48" rx="4" className="obj" /><path d="M288 208 l6 6 l12 -12" className="check-cream" /><text x="316" y="213" className="tiny start">you confirm</text></g>
      </g>
      <Pk i={0} role="code" path={[[240, 152], [456, 152]]} />
      {/* 2. la clé naît dans l'hôte ; Hedera l'a admis */}
      <g className="hk hs2">
        <path d="M696 88 H972" className="ln-proof" />
        <Pill x={832} y={88} text="admitted" role="proof" />
        <g className="pop"><circle cx="556" cy="206" r="12" className="key" /><path d="M568 206 H608 M596 206 v10 M604 206 v8" className="key" /><text x="576" y="252" className="tiny">agent key</text></g>
        <g className="pop"><circle cx={R.x + R.w} cy={R.y} r="18" className="seal-proof" /><path d={`M${R.x + R.w - 8} ${R.y} l5 6 l11 -12`} className="check-ink" /></g>
      </g>
      <Pk i={1} role="proof" path={[[696, 88], [972, 88]]} />
      {/* 3. il dépense depuis ton compte, par ton coffre : deux autorisations HIP-336 */}
      <g className="hk hs3">
        <path d="M576 280 V376" className="ln-code" />
        <path d="M240 384 H456" className="ln-money h-allow" />
        <path d="M240 448 H456" className="ln-money h-allow" />
        <Pill x={348} y={384} text="USDC, HIP-336" role="money" />
        <Pill x={348} y={448} text="HBAR, HIP-336" role="money" />
      </g>
      <Pk i={2} role="money" path={[[240, 384], [456, 384]]} />
      {/* 4. il échange sur SaucerSwap, au-dessus du plancher écrit sur la chaîne */}
      <g className="hk hs4">
        <path d="M696 420 H912" className="ln-money" />
        <Pill x={804} y={420} text="floor on chain" role="money" />
      </g>
      <Pk i={3} role="money" path={[[696, 420], [912, 420]]} />
      {/* 5. chaque décision dans son journal HCS ; le coffre refuse le reste */}
      <g className="hk hs5">
        <path d="M696 256 H912" className="ln-code" />
        <Pill x={804} y={256} text="each decision" role="code" />
        <path d="M680 280 V372" className="ln-threat" />
        <g className="pop"><rect x="672" y="368" width="16" height="8" className="breach" /><Pill x={760} y={336} text="refused" role="threat" /></g>
      </g>
      <Pk i={4} role="code" path={[[696, 256], [912, 256]]} />
      {/* 6. tu l'arrêtes depuis ton compte, sans l'enclave */}
      <g className="hk hs6">
        <g className="pop"><Pill x={348} y={416} text="stop, allowances to 0" role="code" /></g>
      </g>
      <Pk i={5} role="code" path={[[240, 416], [456, 416]]} />
      <Legend y={588} items={[["code", "flow"], ["proof", "verified"], ["money", "money"], ["threat", "refused"]]} />
    </svg>
  );
}

// ------------------------------------------------------------------------------------------------- panneau 2, bureau
function HederaSite() {
  return (
    <svg className="schema schema-desk hb-svg" viewBox="0 0 1152 616" role="img"
      aria-label="How it lives in our installer and site. One line installs Sealy for OpenCode or Claude Code. init makes two wallets, takes the demo credit, discovers the machines and checks the gateway's admission on Hedera. In Claude Code, the skills launch-online-agent and manage-online-agents drive the MCP fleet tools. Every fleet spend opens a confirmation dialog with a mandatory field. The Agents and Proofs pages read it all from Hedera.">
      <rect x="0" y="0" width="1152" height="616" rx="8" className="plate" />
      {Array.from({ length: 90 }, (_, i) => <rect key={i} x={24 + i * 12} y="487" width="2" height="2" className="ground" />)}
      <g className="hs0">
        <rect x="48" y="64" width="384" height="96" rx="4" className="obj" />
        <line x1="48" y1="88" x2="432" y2="88" className="detail" />
        {[0, 1, 2].map((k) => <rect key={k} x={64 + k * 12} y="73" width="6" height="6" className="vent" />)}
        <text x="72" y="124" className="tiny start">$ curl -fsSL</text>
        <text x="88" y="146" className="tiny start">{INSTALLER_URL.replace(/^https:\/\//, "")} | sh</text>
        <rect x="48" y="256" width="384" height="208" rx="4" className="obj" />
        <text x="72" y="292" className="node start">init</text>
        {["two wallets", "demo credit", "machines discovered", "gateway checked on Hedera"].map((t, k) => (
          <g key={t}><rect x="72" y={316 + k * 36} width="16" height="16" rx="2" className="obj-in" /><text x="104" y={329 + k * 36} className="tiny start">{t}</text></g>
        ))}
        <text x="240" y="508" className="node">Your machine</text>
        <text x="240" y="532" className="tiny">OpenCode or Claude Code</text>
        <circle cx="1008" cy="104" r="36" className="obj" />
        <Logo name="hedera" x="984" y="80" w="48" h="48" />
        <text x="1008" y="168" className="node">Hedera</text>
        <rect x="528" y="64" width="288" height="232" rx="4" className="obj" />
        <Logo name="claudecode" x="544" y="76" w="28" h="28" />
        <text x="672" y="98" className="node">MCP server</text>
        {["fleet_plan, fleet_launch", "fleet_list, fleet_status", "fleet_pause, fleet_stop"].map((t, k) => <text key={t} x="672" y={224 + k * 24} className="tiny">{t}</text>)}
        <rect x="528" y="352" width="288" height="112" rx="4" className="obj" />
        <text x="552" y="384" className="tiny start">Confirm the total budget</text>
        <rect x="552" y="400" width="200" height="32" rx="2" className="obj-in" />
        <rect x="768" y="408" width="16" height="16" rx="2" className="obj-in" />
        <text x="672" y="508" className="node">Dialog</text>
        <rect x="912" y="312" width="88" height="128" rx="4" className="obj" />
        <rect x="1016" y="312" width="88" height="128" rx="4" className="obj" />
        {[0, 1].map((k) => <g key={k}><line x1={912 + k * 104} y1="336" x2={1000 + k * 104} y2="336" className="detail" />{[0, 1, 2].map((j) => <rect key={j} x={928 + k * 104} y={352 + j * 24} width={j === 1 ? 40 : 56} height="8" rx="2" className="code-line-s" />)}</g>)}
        <text x="956" y="508" className="node">Agents</text>
        <text x="1060" y="508" className="node">Proofs</text>
      </g>
      {/* 7. une ligne installe tout */}
      <g className="hk hs7">
        <path d="M240 160 V256" className="ln-code" />
        <Pill x={240} y={208} text="one line" role="code" />
      </g>
      <Pk i={6} role="code" path={[[240, 160], [240, 256]]} />
      {/* 8. init vérifie sur Hedera */}
      <g className="hk hs8">
        <path d="M432 432 H496 V40 H1008 V68" className="ln-proof" />
        <Pill x={760} y={40} text="admission checked" role="proof" />
        <g className="pop">{[0, 1, 2, 3].map((k) => <path key={k} d={`M75 ${324 + k * 36} l4 4 l8 -8`} className="check-cream" />)}</g>
      </g>
      <Pk i={7} role="proof" path={[[432, 432], [496, 432], [496, 40], [1008, 40], [1008, 68]]} />
      {/* 9. deux compétences, les outils de la flotte */}
      <g className="hk hs9">
        <path d="M432 288 H528" className="ln-code" />
        <g className="pop"><Pill x={672} y={140} text="launch-online-agent" role="code" /><Pill x={672} y={180} text="manage-online-agents" role="code" /></g>
      </g>
      <Pk i={8} role="code" path={[[432, 288], [528, 288]]} />
      {/* 10. un dialogue avant toute dépense */}
      <g className="hk hs10">
        <path d="M672 296 V352" className="ln-code" />
        <Pill x={672} y={324} text="mandatory field" role="code" />
        <g className="pop"><path d="M771 416 l4 4 l8 -8" className="check-cream" /></g>
      </g>
      <Pk i={9} role="code" path={[[672, 296], [672, 352]]} />
      {/* 11. on le lit sur le site */}
      <g className="hk hs11">
        <path d="M1008 184 V296 H956 V312 M1008 296 H1060 V312" className="ln-proof" />
        <Pill x={1008} y={240} text="read from Hedera" role="proof" />
      </g>
      <Pk i={10} role="proof" path={[[1008, 184], [1008, 296], [956, 296], [956, 312]]} />
      <Legend y={588} items={[["code", "flow"], ["proof", "verified"]]} />
    </svg>
  );
}

// ------------------------------------------------------------------------------------------------- téléphone
function HederaAgentPhone() {
  return (
    <svg className="schema schema-phone hb-svg" viewBox="0 0 400 600" aria-hidden="true">
      <rect x="0" y="0" width="400" height="600" rx="8" className="plate" />
      <g className="hs0">
        <rect x="24" y="40" width="112" height="72" rx="4" className="obj" />
        {[0, 1].map((k) => <rect key={k} x="36" y={60 + k * 16} width={k ? 56 : 80} height="6" rx="2" className="code-line-s" />)}
        <text x="80" y="132" className="node-s">You</text>
        <g className="h-rack">
          <rect x="216" y="24" width="160" height="160" rx="4" className="rack" />
          <rect x="226" y="34" width="140" height="40" rx="2" className="unit" />
          <text x="296" y="59" className="tdx-c">Intel TDX</text>
          <rect x="226" y="82" width="140" height="92" rx="2" className="window" />
        </g>
        <text x="296" y="204" className="node-s">Fleet host</text>
        <circle cx="72" cy="236" r="24" className="obj" />
        <Logo name="hedera" x="56" y="220" w="32" h="32" />
        <text x="72" y="280" className="node-s">Hedera</text>
        <rect x="24" y="316" width="112" height="72" rx="4" className="obj" />
        <Logo name="usdc" x="36" y="328" w="22" h="22" />
        <Logo name="hedera" x="36" y="356" w="22" h="22" />
        <text x="80" y="408" className="node-s">Your account</text>
        <rect x="216" y="300" width="160" height="88" rx="4" className="obj" />
        <text x="296" y="350" className="tdx-c">AgentVault</text>
        <text x="296" y="408" className="node-s">holds no money</text>
        <rect x="24" y="456" width="152" height="64" rx="4" className="obj" />
        <text x="100" y="494" className="tdx-c">V1, V2</text>
        <text x="100" y="540" className="node-s">SaucerSwap</text>
        <rect x="224" y="456" width="152" height="64" rx="4" className="obj" />
        {[0, 1].map((k) => <line key={k} x1="240" y1={476 + k * 20} x2={k ? 320 : 360} y2={476 + k * 20} className="detail" />)}
        <text x="300" y="540" className="node-s">HCS journal</text>
      </g>
      <g className="hk hs1"><path d="M136 76 H216" className="ln-code" /><Pill x={176} y={76} text="plan" role="code" /><g className="pop"><path d="M60 150 l5 5 l10 -10" className="check-cream" /><text x="80" y="160" className="tiny start">confirm</text></g></g>
      <Pk i={0} role="code" path={[[136, 76], [216, 76]]} />
      <g className="hk hs2"><path d="M216 168 H160 V236 H96" className="ln-proof" /><Pill x={160} y={200} text="admitted" role="proof" /><g className="pop"><circle cx="280" cy="128" r="10" className="key" /><path d="M290 128 H322 M312 128 v8" className="key" /></g></g>
      <Pk i={1} role="proof" path={[[216, 168], [160, 168], [160, 236], [96, 236]]} />
      <g className="hk hs3"><path d="M296 184 V300" className="ln-code" /><path d="M136 336 H216" className="ln-money h-allow" /><path d="M136 372 H216" className="ln-money h-allow" /><Pill x={176} y={354} text="HIP-336" role="money" /></g>
      <Pk i={2} role="money" path={[[136, 336], [216, 336]]} />
      <g className="hk hs4"><path d="M256 388 V424 H100 V456" className="ln-money" /><Pill x={178} y={424} text="floor" role="money" /></g>
      <Pk i={3} role="money" path={[[256, 388], [256, 424], [100, 424], [100, 456]]} />
      <g className="hk hs5"><path d="M376 120 H392 V488 H376" className="ln-code" /><path d="M344 184 V296" className="ln-threat" /><g className="pop"><rect x="336" y="294" width="16" height="6" className="breach" /><Pill x={344} y={240} text="refused" role="threat" /></g></g>
      <Pk i={4} role="code" path={[[376, 120], [392, 120], [392, 488], [376, 488]]} />
      <g className="hk hs6"><g className="pop"><Pill x={176} y={318} text="stop" role="code" /></g></g>
      <Pk i={5} role="code" path={[[136, 318], [216, 318]]} />
    </svg>
  );
}

function HederaSitePhone() {
  return (
    <svg className="schema schema-phone hb-svg" viewBox="0 0 400 600" aria-hidden="true">
      <rect x="0" y="0" width="400" height="600" rx="8" className="plate" />
      <g className="hs0">
        <rect x="24" y="24" width="352" height="72" rx="4" className="obj" />
        <text x="40" y="54" className="tiny start">$ curl -fsSL</text>
        <text x="40" y="78" className="tiny start">{INSTALLER_URL.replace(/^https:\/\//, "")} | sh</text>
        <rect x="24" y="136" width="192" height="192" rx="4" className="obj" />
        <text x="40" y="164" className="node-s start">init</text>
        {["two wallets", "demo credit", "machines found", "gateway checked"].map((t, k) => (
          <g key={t}><rect x="40" y={184 + k * 32} width="14" height="14" rx="2" className="obj-in" /><text x="64" y={196 + k * 32} className="tiny start">{t}</text></g>
        ))}
        <circle cx="312" cy="176" r="28" className="obj" />
        <Logo name="hedera" x="294" y="158" w="36" h="36" />
        <text x="312" y="228" className="node-s">Hedera</text>
        <rect x="24" y="360" width="352" height="112" rx="4" className="obj" />
        <text x="200" y="384" className="node-s">MCP server</text>
        <rect x="24" y="504" width="184" height="72" rx="4" className="obj" />
        <text x="116" y="532" className="tiny">confirm the budget</text>
        <rect x="40" y="544" width="112" height="20" rx="2" className="obj-in" />
        <rect x="216" y="504" width="76" height="72" rx="4" className="obj" />
        <rect x="300" y="504" width="76" height="72" rx="4" className="obj" />
        <text x="254" y="546" className="node-s">Agents</text>
        <text x="338" y="546" className="node-s">Proofs</text>
      </g>
      <g className="hk hs7"><path d="M120 96 V136" className="ln-code" /></g>
      <Pk i={6} role="code" path={[[120, 96], [120, 136]]} />
      <g className="hk hs8"><path d="M216 296 H312 V204" className="ln-proof" /><Pill x={264} y={264} text="checked" role="proof" /><g className="pop">{[0, 1, 2, 3].map((k) => <path key={k} d={`M42 ${191 + k * 32} l4 4 l7 -7`} className="check-cream" />)}</g></g>
      <Pk i={7} role="proof" path={[[216, 296], [312, 296], [312, 204]]} />
      <g className="hk hs9"><path d="M120 328 V360" className="ln-code" /><g className="pop"><Pill x={200} y={416} text="launch-online-agent" role="code" /><Pill x={200} y={448} text="manage-online-agents" role="code" /></g></g>
      <Pk i={8} role="code" path={[[120, 328], [120, 360]]} />
      <g className="hk hs10"><path d="M120 472 V504" className="ln-code" /><g className="pop"><path d="M158 549 l4 4 l8 -8" className="check-cream" /></g></g>
      <Pk i={9} role="code" path={[[120, 472], [120, 504]]} />
      <g className="hk hs11"><path d="M340 176 H392 V488 H254 V504 M338 488 V504" className="ln-proof" /></g>
      <Pk i={10} role="proof" path={[[340, 176], [392, 176], [392, 488], [338, 488], [338, 504]]} />
    </svg>
  );
}

/** Les preuves du panneau, lues dans l'indexeur : chaque identifiant est un lien HashScan. */
function Proofs({ p, panel }: { p: HederaProofs | null; panel: 0 | 1 }) {
  const link = (l: { label: string; id: string; href: string } | null) => (l ? (p?.demo ? <span>{l.label} {l.id} (example)</span> : <a href={l.href} target="_blank" rel="noreferrer">{l.label} {l.id}</a>) : null);
  if (panel === 1) return (
    <p className="note hb-proofs">See it: <a href="/proofs">the machines, one by one</a>, <a href="/agents">the agents' books</a>, <a href="/install.sh">the installer</a>.</p>
  );
  const a = p?.agent;
  return (
    <p className="note hb-proofs">
      {a ? <>Live: <a href={a.page}>{a.name}</a>, {link(a.vault)}{a.journal ? <>, {link(a.journal)}</> : null}{a.hostAdmission && !p?.demo ? <>, <a href={a.hostAdmission} target="_blank" rel="noreferrer">its host's admission</a></> : null}. </> : null}
      {p?.factory ? <>{link(p.factory)}. </> : null}
      <a href="/agents">Every agent</a>
    </p>
  );
}

export function HederaScene() {
  const sec = useRef<HTMLElement>(null);
  const [still] = useState(() => prefersReduced());
  const [proofs, setProofs] = useState<HederaProofs | null>(null);
  // le pas du schéma et ses flèches (Back, Next, ← →), branchés par l'effet de la scène
  const [arrows] = useState(() => slideControl(HEDERA_STEPS.length));

  useEffect(() => {
    let alive = true;
    void readHedera({ demo: DEMO }).then((p) => { if (alive) setProofs(p); }, () => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    const s = sec.current!;
    const q = (sel: string) => gsap.utils.toArray<Element>(s.querySelectorAll(sel));
    const caption = s.querySelector<HTMLElement>(".sol-label");
    const counter = s.querySelector<HTMLElement>(".sol-count");
    const panelName = s.querySelector<HTMLElement>(".hb-panel");
    const track = s.querySelector<HTMLElement>(".sol-track");
    let last = -9;
    const setStep = (i: number) => {
      if (i === last) return;
      last = i;
      const st = HEDERA_STEPS[i]!;
      s.dataset.face = st.face; s.dataset.say = st.say; s.dataset.step = String(i);
      if (caption) caption.textContent = st.label;
      if (counter) counter.textContent = `Step ${i + 1} of ${HEDERA_STEPS.length}`;
      if (panelName) panelName.textContent = PANELS[i < P1 ? 0 : 1]!;
      s.querySelectorAll<HTMLElement>(".sol-dots span").forEach((d, k) => (d.dataset.on = k <= i ? "1" : "0"));
    };
    setStep(0);
    if (still) {
      // immobile : les deux schémas complets, empilés ; le pas suit le panneau qui tient le milieu de l'écran
      const ts = [0, 1].map((k) => ScrollTrigger.create({ trigger: s.querySelectorAll(".sol-panel")[k], start: "top 50%", end: "bottom 50%",
        onToggle: (self) => { if (self.isActive) setStep(k === 0 ? P1 - 1 : HEDERA_STEPS.length - 1); } }));
      return () => ts.forEach((t) => t.kill());
    }
    // les pas : un groupe par pas (hs1 à hs11 ; 6/12 : plus h1 à h11, qui prenaient les styles des titres .h1 et .h2 de la
    // page, d'où « you confirm » et « admitted » serrés dans une autre largeur), un paquet par pas (hp0 à hp10)
    gsap.set(q(".hk"), { opacity: 0 });
    gsap.set(q(".pop"), { scale: 0, transformOrigin: "50% 50%" });
    const tl = gsap.timeline({ paused: true, defaults: { ease: "none" } });
    arrows.set(-1);
    HEDERA_STEPS.forEach((_, i) => {
      const t0 = tOfStep(i);
      if (i > 0 && i !== P1) tl.to(q(`.hs${i}`), { opacity: 0.45, duration: 0.15 }, t0);
      tl.to(q(`.hs${i + 1}`), { opacity: 1, duration: 0.15 }, t0);
      q(`.hp${i}`).forEach((el) => {
        const path = JSON.parse((el as SVGElement).dataset.path || "[]") as number[][];
        if (path.length < 2) return;
        const [f, ...rest] = path;
        tl.fromTo(el, { x: f![0]! - 5, y: f![1]! - 5, opacity: 1 }, { keyframes: [...rest.map((p) => ({ x: p[0]! - 5, y: p[1]! - 5, duration: 0.5 / rest.length })), { opacity: 0, duration: 0.05 }], immediateRender: false, ease: "power1.inOut" }, t0 + 0.12);
      });
      const pops = q(`.hs${i + 1} .pop`);
      if (pops.length) tl.to(pops, { scale: 1, duration: 0.2, ease: "back.out(1.6)", stagger: 0.04 }, t0 + 0.5);
    });
    // 6. arrêté sans l'enclave : l'hôte s'éteint, les deux autorisations tombent à zéro
    tl.to(q(".h-rack"), { opacity: 0.3, duration: 0.2 }, tOfStep(5) + 0.3).to(q(".h-allow"), { opacity: 0.2, duration: 0.2 }, tOfStep(5) + 0.3);
    // à la fin de chaque panneau, tout se rallume (le récapitulatif)
    tl.to(q(".hs1, .hs2, .hs3, .hs4, .hs5"), { opacity: 1, duration: 0.1 }, P1 - 0.06);
    tl.to(q(".hs7, .hs8, .hs9, .hs10"), { opacity: 1, duration: 0.1 }, TOTAL - 0.06).to({}, { duration: 0.05 }, TOTAL);
    // le temps du schéma suit les flèches : il joue le pas suivant (1 s par pas, le glissement entre les deux panneaux
    // compris) ou revient vite au précédent
    const clock = { t: 0 };
    const apply = () => {
      tl.time(Math.min(TOTAL, clock.t));
      const slide = gsap.parseEase("power2.inOut")(gsap.utils.clamp(0, 1, clock.t - P1));
      if (track) track.style.transform = `translate3d(${(-slide * 100).toFixed(3)}vw, 0, 0)`;
    };
    let cur = -1;
    let play: gsap.core.Tween | null = null;
    const show = (i: number) => {
      cur = clampStep(i, HEDERA_STEPS.length);
      const target = tOfStep(cur) + 0.94;
      play?.kill();
      const back = target < clock.t;
      play = gsap.to(clock, { t: target, duration: back ? 0.35 : Math.min(2.2, Math.max(0.5, target - clock.t)), ease: back ? "power2.out" : "none", onUpdate: apply });
      setStep(cur);
      arrows.set(cur);
    };
    // Back, Next, ← et → passent par le contrôle (un pas du lecteur sonne et arrête l'avance seule) ; 6/12 (Florent) :
    // à l'arrivée sur le schéma, il avance seul d'un pas toutes les 5 s (arrows.autoplay), le compteur suit
    arrows.bind((k, byReader) => { if (byReader) sfx.step(); show(k); });
    // au téléphone, la bulle reste au-dessus des flèches (et de l'indice tant qu'il se montre)
    const seatFloor = () => { const sp = s.querySelector<HTMLElement>(".seal-spot"); if (sp) sp.dataset.bubbleFloor = String(bubbleFloor(arrows.view())); };
    const unfloor = arrows.subscribe(seatFloor);
    seatFloor();
    // le premier pas se joue quand la partie arrive à l'écran
    const enter = ScrollTrigger.create({ trigger: s, start: "top 55%", end: "bottom 45%", onToggle: (self) => { if (!self.isActive) { arrows.autoplay(false); return; } if (cur < 0) show(0); arrows.autoplay(true); } });
    const onKey = (e: KeyboardEvent) => {
      if (cur < 0 || !enter.isActive || (e.target as Element | null)?.closest?.(KEY_OWNERS)) return;
      if (arrows.key(e)) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => { arrows.autoplay(false); play?.kill(); enter.kill(); tl.kill(); window.removeEventListener("keydown", onKey); unfloor(); arrows.bind(null); arrows.set(-1); };
  }, [still, arrows]);

  return (
    <section ref={sec} id="hedera" className={`planche chapter c-hedera${still ? " is-still" : ""}`} data-chapter="hedera" data-face="welcome" data-phase="proof" data-swell="0.8"
      aria-labelledby="hedera-title" data-say={HEDERA_STEPS[0]!.say} data-stops="0">
      <div className="stage">
        <h2 id="hedera-title" className="lock-title calm">Built for Hedera</h2>
        <div className="seal-spot" data-side="schema" data-bubble="top" data-bubble-floor="62" aria-hidden="true" />
        <div className="sol-track">
          <div className="sol-panel hb-panel-1" data-front-free>
            <HederaAgent />
            <HederaAgentPhone />
            <Proofs p={proofs} panel={0} />
          </div>
          <div className="sol-panel hb-panel-2" data-front-free>
            {still && <h3 className="hb-sub calm">In your assistant</h3>}
            <HederaSite />
            <HederaSitePhone />
            <Proofs p={proofs} panel={1} />
          </div>
        </div>
        <div className="sol-caption hb-caption calm">
          <p className="hb-panel">{PANELS[0]}</p>
          <p className="sol-count" aria-hidden="true">Step 1 of {HEDERA_STEPS.length}</p>
          <p className="sol-label" aria-live="polite">{HEDERA_STEPS[0]!.label}</p>
          <p className="sol-dots" aria-hidden="true">{HEDERA_STEPS.map((_, i) => <span key={i} data-on={i === 0 ? "1" : "0"} />)}</p>
        </div>
        <ol className="sr-only">{HEDERA_STEPS.map((st, i) => <li key={i}>{st.say}</li>)}</ol>
        {still && <ol className="hb-says calm">{HEDERA_STEPS.map((st, i) => <li key={i}>{st.say}</li>)}</ol>}
        {!still && <SlideArrows label="Built for Hedera" control={arrows} />}
      </div>
    </section>
  );
}
