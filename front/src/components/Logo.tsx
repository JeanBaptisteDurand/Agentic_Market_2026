// Logos tiers en usage nominatif (sources : src/assets/logos/SOURCES.md). Ils sont posés dans les schémas SVG comme
// des <svg> imbriqués ; en une encre (crème ou encre nuit) par défaut, USDC garde ses couleurs d'origine.
import intel from "@/assets/logos/intel.svg?raw";
import hedera from "@/assets/logos/hedera.svg?raw";
import claudecode from "@/assets/logos/claudecode.svg?raw";
import opencode from "@/assets/logos/opencode.svg?raw";
import usdc from "@/assets/logos/usdc.svg?raw";
import x402 from "@/assets/logos/x402-wordmark.svg?raw";

const RAW = { intel, hedera, claudecode, opencode, usdc, x402 } as const;
export type LogoName = keyof typeof RAW;

const parse = (raw: string) => {
  const vb = raw.match(/viewBox="([^"]+)"/)?.[1] ?? "0 0 24 24";
  const inner = raw.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "").replace(/<title>[\s\S]*?<\/title>/, "");
  return { vb, inner };
};
const PARSED = Object.fromEntries(Object.entries(RAW).map(([k, v]) => [k, parse(v)])) as Record<LogoName, { vb: string; inner: string }>;

/** Un logo dans un schéma : x, y, largeur, hauteur en unités du schéma ; mono = une seule encre (currentColor). */
export function Logo({ name, x, y, w, h, mono = true, className = "", standalone = false }: { name: LogoName; x: number | string; y: number | string; w: number | string; h: number | string; mono?: boolean; className?: string; standalone?: boolean }) {
  const { vb, inner } = PARSED[name];
  return (
    <svg x={standalone ? undefined : x} y={standalone ? undefined : y} width={w} height={h} viewBox={vb} className={`logo logo-${name} ${mono ? "logo-mono" : ""} ${className}`} aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: inner }} />
  );
}
