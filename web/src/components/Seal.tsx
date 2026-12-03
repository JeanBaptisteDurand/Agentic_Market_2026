import { useMemo } from "react";
import { sealGeometry } from "../lib/guilloche.ts";

/**
 * The seal of a machine or a skill: a guilloché drawn from its image fingerprint (see
 * lib/guilloche.ts). In the seal colour when verified; dashed and muted when it is not (expired,
 * revoked, withdrawn).
 */
export function Seal({
  hash,
  verified,
  size = 112,
  draw = false,
  label,
}: {
  hash: string;
  verified: boolean;
  size?: number;
  /** Draw it once on load (the home page only). */
  draw?: boolean;
  label: string;
}) {
  const g = useMemo(() => sealGeometry(hash, 120), [hash]);
  return (
    <svg
      viewBox={`0 0 ${g.size} ${g.size}`}
      width={size}
      height={size}
      role="img"
      aria-label={label}
      className={`shrink-0 ${verified ? "text-seal" : "text-muted"} ${draw ? "seal-draw" : ""}`}
      style={{ ["--seal-length" as string]: String(g.length) }}
    >
      <title>{label}</title>
      <g fill="none" stroke="currentColor" strokeLinejoin="round" strokeDasharray={verified ? undefined : "2 3"}>
        {g.paths.map((d, i) => (
          <path key={i} d={d} strokeWidth={i === 0 ? 0.55 : 0.7} opacity={verified ? 0.95 - i * 0.12 : 0.6} />
        ))}
      </g>
      <circle cx={g.size / 2} cy={g.size / 2} r={g.size * 0.07} fill="currentColor" opacity={verified ? 0.9 : 0.35} />
    </svg>
  );
}
