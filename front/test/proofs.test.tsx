// La page Proofs (5/12) : ses adresses (les mêmes que le bord du VPS et le serveur local), le registre des onglets dans
// l'ordre de JB, et les onglets de fp1 (Machines, Private AI, Measurement) : leurs lectures et leur rendu, hors ligne.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TAB_ROUTES, routeOf } from "@/pages/proofs/routes";
import { TABS, tabOf } from "@/pages/proofs/tabs";
import { RELAYS, askRegistry, curlFor, decodeBool, isAdmittedCall, parseFullMachines, parseMeasurement, readMeasurement, readIndexer, type FetchLike } from "@/pages/proofs/read";
import { MachinesView } from "@/pages/proofs/tabs/Machines";
import MachinesTab from "@/pages/proofs/tabs/Machines";
import PrivateAi, { OPENCODE } from "@/pages/proofs/tabs/PrivateAi";
import MeasurementTab, { MeasurementView } from "@/pages/proofs/tabs/Measurement";
import { exampleMachines } from "@/data/example";
import { cliCommand } from "@/lib/brand";
import { machines } from "./fixtures";

const ROOT = join(import.meta.dirname, "..", "..");
const caddy = readFileSync(join(ROOT, "ops", "vps", "Caddyfile.sealcell"), "utf8");
const json = (status: number, body: unknown) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const render = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe("the addresses of the Proofs page", () => {
  it("opens each of the ten old explorer URLs on its tab, with or without a final /, in any case", () => {
    const cases: Array<[string, string]> = [
      ["/inference", "inference"], ["/skills", "skills"], ["/skills/video-cut", "skills"], ["/skills/", "skills"], ["/trapped", "trapped"],
      ["/agents", "agents"], ["/agents/dca-1", "agents"], ["/templates/", "templates"], ["/data-seller", "data-seller"],
      ["/proofs", "machines"], ["/PROOFS/", "machines"], ["/measurement", "measurement"],
    ];
    for (const [p, key] of cases) expect(routeOf(p)?.key, p).toBe(key);
    for (const p of ["/", "/market", "/proofsx", "/skillset", "/templates/x", "/measurement/results.json", "/nowhere"]) expect(routeOf(p), p).toBeNull();
  });

  it("are the paths the edge sends to the front (ops/vps/Caddyfile.sealcell, @front_pages)", () => {
    const line = caddy.split("\n").find((l) => l.trim().startsWith("@front_pages path "));
    const patterns = (line ?? "").trim().split(/\s+/).slice(2).filter((p) => !["/", "/market", "/market/"].includes(p));
    const edge = (path: string) => patterns.some((p) => (p.endsWith("*") ? path.toLowerCase().startsWith(p.slice(0, -1)) : path.toLowerCase() === p));
    const samples = ["/proofs", "/proofs/", "/skills", "/skills/", "/skills/a", "/skills/a/b", "/agents", "/agents/x", "/templates", "/templates/", "/templates/x", "/data-seller", "/data-seller/",
      "/inference", "/inference/", "/trapped", "/trapped/x", "/measurement", "/measurement/", "/measurement/results.json", "/proofsx", "/skillsx", "/agentsx", "/nowhere", "/SKILLS/A"];
    for (const p of samples) expect(routeOf(p) !== null, p).toBe(edge(p));
    // chaque onglet a son adresse servie par le bord
    for (const t of TAB_ROUTES) expect(edge(t.path), t.path).toBe(true);
  });

  it("lists the eight tabs in JB's order, each with its component", () => {
    expect(TABS.map((t) => t.label)).toEqual(["Private AI", "Sealed skills", "Trapped skill", "Online agents", "Agent templates", "Data seller", "Machines on Hedera", "Measurement"]);
    expect(TABS.map((t) => t.path)).toEqual(["/inference", "/skills", "/trapped", "/agents", "/templates", "/data-seller", "/proofs", "/measurement"]);
    for (const t of TABS) expect(typeof t.component, t.key).toBe("function");
    expect(tabOf("/agents/dca-5")?.key).toBe("agents");
  });
});

describe("asking EnclaveRegistry from the browser", () => {
  it("encodes isAdmitted(key, role) exactly as viem does", () => {
    // encodeFunctionData de viem 2, sur l'ABI ENCLAVE_REGISTRY_READ_ABI de @am/sdk
    expect(isAdmittedCall("0x1111111111111111111111111111111111111111", "skill:video-cut")).toBe(
      "0x734211d0" + "0".repeat(24) + "1".repeat(40) + "0".repeat(62) + "40" + "0".repeat(63) + "f" + "736b696c6c3a766964656f2d637574" + "0".repeat(34),
    );
    expect(() => isAdmittedCall("0x12", "inference")).toThrow();
  });

  it("reads a bool and nothing else", () => {
    expect(decodeBool(`0x${"0".repeat(63)}1`)).toBe(true);
    expect(decodeBool(`0x${"0".repeat(64)}`)).toBe(false);
    expect(() => decodeBool(`0x${"0".repeat(63)}2`)).toThrow();
    expect(() => decodeBool("0x01")).toThrow();
  });

  it("uses the sdk's two public relays, which the site's policy admits", async () => {
    const sdkName = "@am/sdk";
    const sdk = (await import(/* @vite-ignore */ sdkName)) as { PUBLIC_RELAYS: ReadonlyArray<{ url: string }> };
    expect([...RELAYS]).toEqual(sdk.PUBLIC_RELAYS.map((r) => r.url));
    for (const r of RELAYS) expect(caddy).toContain(new URL(r).origin);
  });

  it("falls back to the second relay, and never asks our servers", async () => {
    const asked: string[] = [];
    const fetchFn: FetchLike = async (url, init) => {
      asked.push(url);
      expect(JSON.parse(String(init?.body)).params[0].data).toBe(isAdmittedCall("0x1111111111111111111111111111111111111111", "inference"));
      return url === RELAYS[0] ? json(502, "down") : json(200, { jsonrpc: "2.0", id: 1, result: `0x${"0".repeat(63)}1` });
    };
    await expect(askRegistry("0x0000000000000000000000000000000000b31231", "0x1111111111111111111111111111111111111111", "inference", fetchFn)).resolves.toEqual({ admitted: true, relay: "296.rpc.thirdweb.com" });
    expect(asked).toEqual([...RELAYS]);
    await expect(askRegistry("0x0000000000000000000000000000000000b31231", "0x1111111111111111111111111111111111111111", "inference", async () => json(500, {}))).rejects.toThrow();
    expect(curlFor("0x0000000000000000000000000000000000b31231", "0x1111111111111111111111111111111111111111", "inference")).toContain("https://testnet.hashio.io/api");
  });
});

describe("the Machines tab", () => {
  it("reads the whole /api/machines answer, and the front's example data", () => {
    const m = parseFullMachines(machines);
    expect(m.registry.address).toBe("0x0000000000000000000000000000000000b31231");
    expect(m.machines[1]).toMatchObject({ role: "inference", route: "C", systemImage: "dstack-0.6.6", erc8004Tag: "tdx-dcap-verifier", hbarBalance: "24.00", proof: { sequence: 3 } });
    expect(parseFullMachines(structuredClone(exampleMachines)).machines).toHaveLength(6);
    expect(() => parseFullMachines({ ...machines, registry: { ...machines.registry, address: "nope" } })).toThrow();
  });

  it("files the indexer's refusals as the explorer does", async () => {
    expect(await readIndexer("/api/machines", parseFullMachines, async () => json(503, { error: "not-deployed", message: "EnclaveRegistry is not deployed yet." }))).toEqual({ kind: "not-deployed", message: "EnclaveRegistry is not deployed yet." });
    expect((await readIndexer("/api/machines", parseFullMachines, async () => json(503, { error: "warming-up", message: "Starting." }))).kind).toBe("pending");
    expect((await readIndexer("/api/machines", parseFullMachines, async () => json(200, { machines: 1 }))).kind).toBe("failed");
    expect((await readIndexer("/api/machines", parseFullMachines, async () => { throw new Error("offline"); })).kind).toBe("failed");
  });

  it("shows the machines verified now, then the earlier admissions, with their links", () => {
    const html = render(createElement(MachinesView, { data: parseFullMachines(machines) }));
    expect(html).toContain("5 machines verified now");
    expect(html).toContain("Private inference gateway");
    expect(html).toContain("Skill trapped-demo");
    expect(html).toContain("1 earlier admission");
    expect(html).toContain("https://hashscan.io/testnet/contract/0.0.11735601");
    expect(html).toContain("message 3");
  });

  it("starts by saying it is reading, and offers the checks anyone can make", () => {
    const html = render(createElement(MachinesTab, { path: "/proofs", query: new URLSearchParams() }));
    expect(html).toContain("Reading the machines");
    expect(html).toContain("Verify it yourself");
    expect(html).toContain("Available as soon as a machine is admitted.");
  });
});

describe("the Private AI tab", () => {
  it("gives the honest install command and the settings by hand", () => {
    const html = render(createElement(PrivateAi, { path: "/inference", query: new URLSearchParams() }));
    expect(html).toContain(cliCommand("init"));
    expect(html).toContain(cliCommand("up"));
    expect(html).toContain("Runs from a clone of");
    expect(html).not.toContain("npm");
    expect(html).toContain("Reading the gateway");
    expect(OPENCODE).toContain('"command": ["node", "<your clone>/packages/cli/src/cli.ts", "mcp"]');
    expect(JSON.parse(OPENCODE.replace("<your clone>", "x"))).toBeTruthy();
  });
});

describe("the Measurement tab", () => {
  const sample = {
    version: 1, publishedAt: "2026-12-05", task: "Fix the failing test.", agent: "OpenCode 2", model: "DeepSeek V4.1 Flash",
    repos: [{ name: "fake-env", url: "https://github.com/x/fake-env", commit: null, before: { bytesToProvider: 20480, filesSent: 7, secretsFound: 1 }, after: { bytesInClearToUnverified: 0, bytesSealed: 18000 } }],
    limits: ["Five repositories."], scriptsUrl: null,
  };

  it("reads the published results, and says when there are none yet", async () => {
    expect(parseMeasurement(sample).repos[0]?.before.secretsFound).toBe(1);
    expect(() => parseMeasurement({ ...sample, version: 2 })).toThrow();
    expect(await readMeasurement(async () => json(404, {}))).toEqual({ kind: "absent" });
    expect(await readMeasurement(async () => new Response("<!doctype html>", { status: 200 }))).toEqual({ kind: "absent" });
    expect((await readMeasurement(async () => json(200, sample))).kind).toBe("ok");
    expect((await readMeasurement(async () => json(200, { version: 1 }))).kind).toBe("failed");
  });

  it("shows before and after, repository by repository, in decimal units as the bridge prints them", () => {
    const html = render(createElement(MeasurementView, { data: parseMeasurement(sample) }));
    expect(html).toContain("20.5 kB");
    expect(html).toContain("0 B");
    expect(html).toContain("18.0 kB");
    expect(html).toContain("Before: secrets found");
    expect(html).not.toContain(">Secrets found<");
    expect(html).toContain("After: sealed to the verified gateway");
    expect(html).toContain("zero by design");
    // la phrase porte sur le contenu : des requêtes sans contenu (lire une attestation, acheter du crédit) passent en clair
    expect(html).toContain("no code path of our bridge sends the session&#x27;s content in clear");
    expect(html).not.toContain("sends anything in clear");
    expect(html).toContain("the agent opened its fake .env: all six fake keys went sealed to the verified gateway, 0 B in clear");
    expect(html).toContain("Five repositories.");
    expect(html).not.toContain("redone");
  });

  it("keeps the runs' retry field and says which runs were redone", () => {
    const repo = sample.repos[0] as (typeof sample.repos)[number];
    const redone = {
      ...sample,
      repos: [
        { ...repo, before: { ...repo.before, retry: true }, after: { ...repo.after, retry: false } },
        { ...repo, name: "other", before: { ...repo.before, retry: true } },
        { ...repo, name: "third" },
      ],
    };
    const data = parseMeasurement(redone);
    expect(data.repos.map((r) => [r.before.retry, r.after.retry])).toEqual([[true, false], [true, false], [false, false]]);
    expect(parseMeasurement(sample).repos[0]?.before.retry).toBe(false);
    expect(() => parseMeasurement({ ...sample, repos: [{ ...repo, before: { ...repo.before, retry: "yes" } }] })).toThrow();
    const html = render(createElement(MeasurementView, { data }));
    expect(html).toContain("before run redone");
    expect(html).toContain("Redone once: the 2 before runs of fake-env and other.");
    expect(html).toContain("The stop was ours, not the agent&#x27;s");
    // l'attente n'est pas bornée à 8 minutes : deux des trois premiers essais n'avaient pas repris au bout de 8
    expect(html).toContain("about 6 minutes for one session alone, 8 or more with three at once");
  });

  it("says how it is measured: why the protocol changed, and that no code path of the bridge sends content in clear", () => {
    const html = render(createElement(MeasurementTab, { path: "/measurement", query: new URLSearchParams() }));
    expect(html).toContain("instead of Claude Code and the Anthropic API, so that the same agent and the same model run before and after, with no Anthropic key needed");
    expect(html).toContain("none, by design, since no code path of the bridge sends content in clear");
    expect(html).toContain("One session per repository, before and after");
  });
});
