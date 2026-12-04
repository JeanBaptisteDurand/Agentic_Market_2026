/**
 * Tests written by the mutation lane (docs/mutation.md): each kills a mutant of a guard that
 * survived every other test of this package. The mutant's id is in the test's name.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { checkSkillCompose } from "../src/skillComposeCheck.ts";

/** A skill machine's compose as `@am/skill-base/compose` builds it (the fixture of compose.test.ts). */
const SKILL_COMPOSE = readFileSync(join(import.meta.dirname, "fixtures/skill-trapped-demo.docker-compose.yml"), "utf8");
type Doc = { services: Record<string, Record<string, unknown>> };
const withWorker = (change: (worker: Record<string, unknown>) => void): string => {
  const doc = parse(SKILL_COMPOSE) as Doc;
  change(doc.services["worker"]!);
  return stringify(doc);
};

describe("the skill worker's own allowlist (I3), each setting on its own", () => {
  it("passes the compose we build", () => {
    expect(checkSkillCompose(SKILL_COMPOSE)).toEqual({ ok: true, errors: [] });
  });

  it("M128: a worker with a network, or none named, is refused by the worker's own check", () => {
    for (const mode of [undefined, "bridge", "host"]) {
      const text = withWorker((w) => (mode === undefined ? delete w["network_mode"] : (w["network_mode"] = mode)));
      expect(checkSkillCompose(text).errors, String(mode)).toContain("worker: network_mode must be none (I3)");
    }
  });

  it("M129: a writable root is refused", () => {
    for (const value of [false, undefined, "true"]) {
      const text = withWorker((w) => (value === undefined ? delete w["read_only"] : (w["read_only"] = value)));
      expect(checkSkillCompose(text).errors, String(value)).toContain("worker: read_only must be true");
    }
  });

  it("M130: every capability must be dropped", () => {
    for (const value of [[], ["NET_RAW"], undefined]) {
      const text = withWorker((w) => (value === undefined ? delete w["cap_drop"] : (w["cap_drop"] = value)));
      expect(checkSkillCompose(text).errors, JSON.stringify(value)).toContain("worker: cap_drop must be exactly ALL");
    }
  });

  it("M132: a $ in the worker's environment is refused (Docker Compose would put a secret of the machine there)", () => {
    const text = withWorker((w) => ((w["environment"] as Record<string, string>)["SKILL_WORKER_TIMEOUT_MS"] = "$HEDERA_JSON_RPC_BACKUP_URL"));
    expect(checkSkillCompose(text).errors).toContain("worker: no secret in its environment (no $ at all)");
  });
});
