// Which version of its skill each skill machine runs (6/12: two "Skill video-cut · Verified now" cards and two
// "video-cut" rows in the books, one machine on 1.0.1 and one on 1.0.0, with nothing to tell them apart). A machine's
// image fingerprint, admitted by EnclaveRegistry, is compared with the fingerprint SkillRegistry holds for each version.
import { useEffect, useState } from "react";
import { DEMO } from "@/data/api";
import { loadSkillImages, type Machine, type SkillImage } from "./read";

/** The skills the machines run, by image fingerprint (read once the machines are known; null while unknown). */
export function useSkillImages(machines: readonly Pick<Machine, "role">[] | null): Map<string, SkillImage> | null {
  const [images, setImages] = useState<Map<string, SkillImage> | null>(null);
  const skills = (machines ?? []).filter((m) => m.role.startsWith("skill:")).map((m) => m.role.slice(6)).sort().join(",");
  useEffect(() => {
    if (DEMO || skills === "") return;
    let alive = true;
    void loadSkillImages(skills.split(",")).then(
      (m) => {
        if (alive) setImages(m);
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [skills]);
  return images;
}

/** The version a skill machine runs: its image fingerprint against the ones SkillRegistry holds for each version. */
export function skillVersionOf(m: Pick<Machine, "role" | "imageId">, images: Map<string, SkillImage> | null): SkillImage | null {
  if (!images || !m.role.startsWith("skill:")) return null;
  const hit = images.get(m.imageId.toLowerCase());
  return hit && hit.skill === m.role.slice(6) ? hit : null;
}

/** Machine address (lower case) → the version of its skill, for the machines whose version is known. */
export function versionsByAddress(machines: readonly Pick<Machine, "address" | "role" | "imageId">[] | null, images: Map<string, SkillImage> | null): Map<string, SkillImage> {
  const out = new Map<string, SkillImage>();
  for (const m of machines ?? []) {
    const v = skillVersionOf(m, images);
    if (v) out.set(m.address.toLowerCase(), v);
  }
  return out;
}
