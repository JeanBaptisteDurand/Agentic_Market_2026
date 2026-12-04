/**
 * I14 hardening (docs/invariants.md, gap H1, closed), for the data seller's compose: the main
 * cases of `enclave/deploy/test/composeHardening.test.ts` (the gateway and the fleet host, with
 * the bypasses of a key list). `checkDockerCompose` checks every machine service against an
 * allowlist: each setting below, giving a container root over the VM (its keys, its dstack
 * socket) or a door out, is refused, and the compose we build still passes.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { checkDockerCompose } from "@am/enclave-deploy";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { dataSellerCompose, type DataSellerComposeInput } from "../src/compose.ts";
import { DATA_SELLER_ROLE } from "../src/seller.ts";

type Service = Record<string, unknown>;

async function built(): Promise<string> {
  const text = await readFile(fileURLToPath(new URL("../deploy/data-seller.example.json", import.meta.url)), "utf8");
  const config = JSON.parse(text) as DataSellerComposeInput & { settings: Record<string, string> };
  const input: DataSellerComposeInput = {
    ...config,
    image: `registry.example/sealcell-data-seller@sha256:${"ab".repeat(32)}`,
    enclaveRegistry: "0x00000000000000000000000000000000006B1A01",
    settings: { ...config.settings, GATEWAY_URL: "https://gateway.example" },
  };
  return dataSellerCompose(input).dockerCompose;
}

function withService(text: string, change: (s: Service) => void): string {
  const doc = parse(text) as { services: Record<string, Service> };
  const first = Object.keys(doc.services)[0]!;
  change(doc.services[first]!);
  return stringify(doc);
}

const escapes: Array<[string, (s: Service) => void]> = [
  ["cap_add: SYS_ADMIN", (s) => void (s["cap_add"] = ["SYS_ADMIN"])],
  ["cap_add: ALL", (s) => void (s["cap_add"] = ["ALL"])],
  ["a host device (/dev/mem)", (s) => void (s["devices"] = ["/dev/mem:/dev/mem"])],
  ["seccomp turned off", (s) => void (s["security_opt"] = ["seccomp:unconfined"])],
  ["the VM's root folder mounted (/:/host)", (s) => void (s["volumes"] = [...((s["volumes"] as unknown[]) ?? []), "/:/host"])],
  ["userns_mode: host", (s) => void (s["userns_mode"] = "host")],
  ["cgroup: host", (s) => void (s["cgroup"] = "host")],
  ["device_cgroup_rules", (s) => void (s["device_cgroup_rules"] = ["c 1:1 rwm"])],
  ["cgroup_parent", (s) => void (s["cgroup_parent"] = "/")],
  ["volumes_from another container", (s) => void (s["volumes_from"] = ["other"])],
  ["runtime", (s) => void (s["runtime"] = "runc")],
  ["an extra security_opt", (s) => void (s["security_opt"] = ["no-new-privileges:true", "apparmor:unconfined"])],
  ["network_mode: bridge", (s) => void (s["network_mode"] = "bridge")],
  ["privileged as the string 'yes'", (s) => void (s["privileged"] = "yes")],
  ["the long form of a bind mount", (s) => void (s["volumes"] = [...((s["volumes"] as unknown[]) ?? []), { type: "bind", source: "/", target: "/host" }])],
  ["a YAML merge key", (s) => void (s["<<"] = { cap_add: ["SYS_ADMIN"] })],
];

describe("I14 hardening (H1): the data seller's compose check refuses every way out of a container", () => {
  it("the compose we build passes, and the four dev-box marks of the spec are refused (controls)", async () => {
    const text = await built();
    expect(checkDockerCompose(text, { role: DATA_SELLER_ROLE }).ok).toBe(true);
    for (const mark of [{ privileged: true }, { pid: "host" }, { network_mode: "host" }, { uts: "host" }]) {
      expect(checkDockerCompose(withService(text, (s) => Object.assign(s, mark)), { role: DATA_SELLER_ROLE }).ok, JSON.stringify(mark)).toBe(false);
    }
  });

  for (const [label, change] of escapes) {
    it(`data-seller: refuses ${label}`, async () => {
      expect(checkDockerCompose(withService(await built(), change), { role: DATA_SELLER_ROLE }).ok).toBe(false);
    });
  }
});
