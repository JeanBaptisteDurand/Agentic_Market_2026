/**
 * Invariant audit (docs/invariants.md, I14, gap H1): `checkDockerCompose` checks the four marks of
 * the dev-box that the spec names (privileged, pid, network_mode and uts at "host"), plus ipc,
 * port 22 and the Docker socket. For the gateway, the fleet host and the data seller it is a list
 * of refusals, not an allowlist (the skill machine's worker and gate have one): other settings that
 * give a container root over the VM, and so a way to the machine's keys or a shell, pass.
 *
 * Today the compose that runs is the one we build (no such setting) and only its exact hash is
 * allowed on chain, so this is defense in depth, not an open door. The `it.fails` cases below
 * show what the check lets through; each should be refused (fix proposed in
 * docs/ai/journal/2026-12-04-invariants.md). When the check is tightened, they turn red: change
 * `it.fails` to `it`. The data seller's compose has the same cases in
 * `enclave/data-seller/test/composeHardening.test.ts` (that package builds it).
 */
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { fleetHostCompose, gatewayCompose } from "../src/compose.ts";
import { checkDockerCompose } from "../src/composeCheck.ts";

const digest = (c: string) => `@sha256:${c.repeat(64)}`;
const common = { imageVersion: "0.1.0", enclaveRegistry: "0x00000000000000000000000000000000006B1A01", facilitatorUrls: ["https://x402.org/facilitator"] };

const machines = [
  { role: "inference", built: gatewayCompose({ ...common, name: "sealcell-gateway", image: `ghcr.io/example/sealcell-gateway${digest("a")}`, redpillAcceptedComposeHashes: ["c".repeat(64)] }) },
  { role: "fleet-host", built: fleetHostCompose({ ...common, name: "sealcell-fleet", image: `ghcr.io/example/sealcell-fleet-host${digest("b")}`, publicUrl: "https://fleet.example.org" }) },
];

type Service = Record<string, unknown>;

/** Settings that give a container root over the VM (its keys, its dstack socket) or an outside door. */
const escapes: Array<[string, (s: Service) => void]> = [
  ["cap_add: SYS_ADMIN", (s) => void (s["cap_add"] = ["SYS_ADMIN"])],
  ["cap_add: ALL", (s) => void (s["cap_add"] = ["ALL"])],
  ["a host device (/dev/mem)", (s) => void (s["devices"] = ["/dev/mem:/dev/mem"])],
  ["seccomp turned off", (s) => void (s["security_opt"] = ["seccomp:unconfined"])],
  ["the VM's root folder mounted (/:/host)", (s) => void (s["volumes"] = [...((s["volumes"] as unknown[]) ?? []), "/:/host"])],
  ["userns_mode: host", (s) => void (s["userns_mode"] = "host")],
  ["cgroup: host", (s) => void (s["cgroup"] = "host")],
];

function withService(text: string, change: (s: Service) => void): string {
  const doc = parse(text) as { services: Record<string, Service> };
  const first = Object.keys(doc.services)[0]!;
  change(doc.services[first]!);
  return stringify(doc);
}

describe("I14 hardening (H1): the compose check refuses every way out of a container", () => {
  it("the composes we build pass the check as they are (the baseline of the cases below)", () => {
    for (const { role, built } of machines) expect(checkDockerCompose(built.dockerCompose, { role }).ok, role).toBe(true);
  });

  it("the four dev-box marks of the spec are refused on each machine (control: these pass today)", () => {
    for (const { role, built } of machines) {
      for (const mark of [{ privileged: true }, { pid: "host" }, { network_mode: "host" }, { uts: "host" }]) {
        const check = checkDockerCompose(withService(built.dockerCompose, (s) => Object.assign(s, mark)), { role });
        expect(check.ok, `${role} ${JSON.stringify(mark)}`).toBe(false);
      }
    }
  });

  // One case per (machine, escape): a fix for one machine or one setting turns exactly its own cases red.
  for (const { role, built } of machines) {
    for (const [label, change] of escapes) {
      it.fails(`${role}: refuses ${label} (fails today: H1)`, () => {
        expect(checkDockerCompose(withService(built.dockerCompose, change), { role }).ok).toBe(false);
      });
    }
  }
});
