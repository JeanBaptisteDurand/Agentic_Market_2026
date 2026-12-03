/**
 * A seal drawn from a hash, like the guilloché of a banknote: three rings of phase-shifted
 * waves whose counts, amplitudes and phases come from the hash's bytes. Two different image
 * fingerprints give two visibly different seals; the same hash always gives the same seal.
 * It is a picture of the hash, not a proof: the proof is the link next to it.
 */
export type SealGeometry = { size: number; paths: string[]; length: number };

function bytesOf(hash: string): number[] {
  const hex = /^0x[0-9a-fA-F]{2,}$/.test(hash) ? hash.slice(2) : "00";
  const out: number[] = [];
  for (let i = 0; i + 1 < hex.length; i += 2) out.push(Number.parseInt(hex.slice(i, i + 2), 16));
  while (out.length < 12) out.push(out.length * 37 + 11);
  return out;
}

export function sealGeometry(hash: string, size = 120): SealGeometry {
  const b = bytesOf(hash);
  const c = size / 2;
  const paths: string[] = [];
  const steps = 360;
  for (let layer = 0; layer < 3; layer++) {
    const base = size * (0.43 - layer * 0.11);
    const lobes = 5 + (b[layer]! % 9) + layer * 2; // waves around the ring
    const amplitude = size * (0.018 + ((b[layer + 3]! % 7) / 7) * 0.03);
    const strands = 3 + (b[layer + 6]! % 4); // phase-shifted copies woven together
    const phase = ((b[layer + 9]! % 32) / 32) * Math.PI * 2;
    let d = "";
    for (let s = 0; s < strands; s++) {
      const shift = phase + (s / strands) * ((Math.PI * 2) / lobes);
      for (let i = 0; i <= steps; i++) {
        const t = (i / steps) * Math.PI * 2;
        const r = base + amplitude * Math.sin(lobes * t + shift) + amplitude * 0.35 * Math.sin((lobes * 2 + 1) * t - shift);
        const x = c + r * Math.cos(t);
        const y = c + r * Math.sin(t);
        d += `${i === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`;
      }
      d += "Z";
    }
    paths.push(d);
  }
  // Roughly the stroke length of the outer layer, for the drawing animation.
  const length = Math.round(Math.PI * size * 0.86 * 4);
  return { size, paths, length };
}
