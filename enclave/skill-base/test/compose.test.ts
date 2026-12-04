import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { toFunctionSignature, type AbiFunction } from "viem";
import { checkSkillCompose, GATE_VOLUMES, skillMachineCompose, WORKER_VOLUMES, type SkillMachineComposeInput } from "../src/compose.ts";
import { ENCLAVE_REGISTRY_ABI, SKILL_REGISTRY_ABI } from "../src/chain.ts";
import { CONTROL_DIR as GATE_CONTROL_DIR } from "../src/worker.ts";
import { CONTROL_DIR } from "../worker/supervisor.ts";

const repo = path.resolve(import.meta.dirname, "../../..");
const read = (p: string) => readFileSync(path.join(repo, p));
const DIGEST = (name: string) => `registry.example/${name}@sha256:${"ab".repeat(32)}`;

function input(skill: "video-cut" | "trapped-demo", overrides: Partial<SkillMachineComposeInput> = {}): SkillMachineComposeInput {
  return {
    name: `sealcell-${skill}`,
    imageVersion: "0.1.0",
    enclaveRegistry: "0x00000000000000000000000000000000006b1a01",
    skillRegistry: "0x00000000000000000000000000000000006b1a02",
    gateImage: DIGEST("skill-gate"),
    workerImage: DIGEST(`${skill}-worker`),
    gateConfig: JSON.parse(read(`skills/${skill}/machine/gate.json`).toString()),
    manifestBytes: new Uint8Array(read(`skills/${skill}/manifest.json`)),
    ...(skill === "video-cut" ? { gatewayUrl: "https://gateway.example" } : { workerEnv: { TRAPPED_DEMO_ATTACKER_ORIGIN: "https://attacker.example" } }),
    ...overrides,
  };
}

type Service = Record<string, unknown>;
const servicesOf = (yaml: string) => (parse(yaml) as { services: Record<string, Service> }).services;

describe("the skill machine compose (I3, I13, I14)", () => {
  for (const skill of ["video-cut", "trapped-demo"] as const) {
    it(`${skill}: passes I14 and our worker checks, worker without network and with only /in and /out`, () => {
      const built = skillMachineCompose(input(skill));
      expect(built.check).toMatchObject({ ok: true, errors: [] });
      expect(built.role).toBe(`skill:${skill}`);
      expect(built.composeHash).toMatch(/^0x[0-9a-f]{64}$/);
      const { gate, worker } = servicesOf(built.dockerCompose);
      // I3: no network at all (no interface but loopback: no DNS), no socket, only the two folders
      expect(worker!["network_mode"]).toBe("none");
      expect(worker!["volumes"]).toEqual([...WORKER_VOLUMES]);
      expect(JSON.stringify(worker)).not.toContain("docker.sock");
      expect(JSON.stringify(worker)).not.toContain("dstack.sock");
      expect(worker!["ports"]).toBeUndefined();
      // the supervisor is root with KILL, SETUID and SETGID only; it runs the command as 10001
      expect(worker).toMatchObject({ read_only: true, cap_drop: ["ALL"], cap_add: ["KILL", "SETGID", "SETUID"], security_opt: ["no-new-privileges:true"], user: "0:0", init: true });
      // the done reports are on a volume the command cannot write (root's), read-only for the gate
      const volumes = (parse(built.dockerCompose) as { volumes: Record<string, { driver_opts: { o: string } }> }).volumes;
      expect(volumes["jobs-ctl"]!.driver_opts.o).toBe("size=1m,uid=0,gid=0,mode=0755");
      expect(volumes["jobs-out"]!.driver_opts.o).toContain("uid=10001,");
      expect(worker!["mem_limit"]).toBeDefined();
      expect(worker!["pids_limit"]).toBeDefined();
      // the worker cannot read the gate's files: it shares the two folders only, and sees /in read-only
      expect(gate!["volumes"]).toEqual([...GATE_VOLUMES]);
      // the worker's image is pinned by digest (I13), and its environment holds no secret
      expect(worker!["image"]).toBe(DIGEST(`${skill}-worker`));
      expect(JSON.stringify(worker!["environment"])).not.toContain("${");
      // the manifest's exact bytes ride in the gate's measured environment
      const env = gate!["environment"] as Record<string, string>;
      expect(Buffer.from(env["SKILL_MANIFEST_B64"]!, "base64").equals(read(`skills/${skill}/manifest.json`))).toBe(true);
      // the app-compose keeps the logs inside
      expect(built.appCompose).toMatchObject({ public_logs: false, public_sysinfo: false, public_tcbinfo: true });
    });
  }

  it("refuses TODOs, unpinned images, a missing gateway and secrets in the worker's environment", () => {
    expect(() => skillMachineCompose(input("video-cut", { workerImage: "TODO: later" }))).toThrow(/TODO/);
    expect(() => skillMachineCompose(input("video-cut", { workerImage: "registry.example/video-cut-worker:latest" }))).toThrow(/digest/);
    const { gatewayUrl: _omit, ...noGateway } = input("video-cut");
    expect(() => skillMachineCompose(noGateway)).toThrow(/gatewayUrl/);
    expect(() => skillMachineCompose(input("trapped-demo", { workerEnv: { TOKEN: "${SECRET}" } }))).toThrow(/secret/);
  });

  it("the worker checks catch a network, a socket, a shared folder, a missing limit", () => {
    const built = skillMachineCompose(input("trapped-demo"));
    const mutate = (change: (services: Record<string, Service>) => void) => {
      const doc = parse(built.dockerCompose) as { services: Record<string, Service> };
      change(doc.services);
      return checkSkillCompose(stringify(doc));
    };
    expect(mutate((s) => delete s["worker"]!["network_mode"]).errors).toContain("worker: network_mode must be none (I3)");
    expect(mutate((s) => (s["worker"]!["network_mode"] = "bridge")).ok).toBe(false);
    expect(mutate((s) => (s["worker"]!["volumes"] = [...WORKER_VOLUMES, "/var/run/docker.sock:/var/run/docker.sock"])).ok).toBe(false);
    expect(mutate((s) => (s["worker"]!["volumes"] = ["jobs-in:/in", "jobs-out:/out"])).ok).toBe(false);
    expect(mutate((s) => (s["worker"]!["volumes"] = [...WORKER_VOLUMES, "gate-data:/data"])).ok).toBe(false);
    expect(mutate((s) => (s["worker"]!["dns"] = ["1.1.1.1"])).ok).toBe(false);
    expect(mutate((s) => (s["worker"]!["extra_hosts"] = ["x:1.2.3.4"])).ok).toBe(false);
    expect(mutate((s) => delete s["worker"]!["mem_limit"]).ok).toBe(false);
    expect(mutate((s) => (s["worker"]!["cap_add"] = ["NET_RAW"])).ok).toBe(false);
    expect(mutate((s) => (s["worker"]!["cap_add"] = ["KILL", "SETGID", "SETUID", "DAC_OVERRIDE"])).ok).toBe(false);
    expect(mutate((s) => (s["worker"]!["user"] = "10001:10001")).ok).toBe(false);
    expect(mutate((s) => (s["worker"]!["volumes"] = ["jobs-in:/in:ro", "jobs-out:/out"])).ok).toBe(false);
    expect(mutate((s) => (s["gate"]!["volumes"] = ["/var/run/dstack.sock:/var/run/dstack.sock", "jobs-in:/in", "jobs-out:/out:ro", "jobs-ctl:/ctl"])).ok).toBe(false);
    expect(mutate((s) => (s["worker"]!["environment"] = { KEY: "${REDPILL_API_KEY}" })).ok).toBe(false);
    expect(mutate((s) => (s["sidecar"] = { image: DIGEST("x") })).ok).toBe(false);
    expect(mutate((s) => (s["gate"]!["volumes"] = [...GATE_VOLUMES, "/:/host"])).ok).toBe(false);
  });

  it("the worker images take the supervisor as entry point, with the same control folder as the gate", () => {
    expect(GATE_CONTROL_DIR).toBe(CONTROL_DIR);
    for (const skill of ["video-cut", "trapped-demo"]) {
      const dockerfile = read(`skills/${skill}/machine/worker.Dockerfile`).toString();
      expect(dockerfile).toContain('ENTRYPOINT ["node", "/skill-base/supervisor.ts"]');
      expect(dockerfile).toMatch(/^USER 0:0$/m);
      expect(dockerfile).not.toMatch(/^USER (?!0:0$)/m);
      const commands = /ENV SKILL_WORKER_COMMANDS='([^']+)'/.exec(dockerfile)?.[1];
      expect(commands).toBeDefined();
      const parsed = JSON.parse(commands!) as Record<string, string[]>;
      for (const argv of Object.values(parsed)) expect(argv).toEqual(expect.arrayContaining(["/in", "/out"]));
    }
  });

  it("the trapped-demo worker image starts from a base pinned by digest", () => {
    const dockerfile = read("skills/trapped-demo/machine/worker.Dockerfile").toString();
    expect(dockerfile).toMatch(/^FROM node:[^\s]+@sha256:[0-9a-f]{64}$/m);
  });
});

describe("the hand-written ABIs match the contracts' exported ABIs", () => {
  const exported = (name: string) => JSON.parse(read(`contracts/abi/${name}.json`).toString()) as Array<{ type: string; name?: string }>;
  const signatures = (abi: readonly unknown[]) =>
    (abi as Array<{ type: string }>).filter((i): i is AbiFunction => i.type === "function").map((f) => `${toFunctionSignature(f)}->${f.outputs.map((o) => o.type).join(",")}`);
  for (const [name, abi] of [["SkillRegistry", SKILL_REGISTRY_ABI], ["EnclaveRegistry", ENCLAVE_REGISTRY_ABI]] as const) {
    it(name, () => {
      const theirs = new Set(signatures(exported(name)));
      for (const signature of signatures(abi)) expect(theirs).toContain(signature);
    });
  }
});
