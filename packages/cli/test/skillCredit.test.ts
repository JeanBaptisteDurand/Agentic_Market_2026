/**
 * `skill_run` pays a sealed skill with its prepaid credit (red team goal 5, the payment window of
 * a long call: docs/contracts/enclave-api.md, "Prepaid skill credit"), end to end against a real skill machine
 * (the kit and the skill base's gate, offline, its worker a small node script): the credit is
 * bought in x402 under I16 and I11 before the upload, the run spends it, the outputs are written;
 * a failed run keeps the credit for the next one; a machine that sells no credit is paid per call.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseUsdc } from "@am/sdk";
import type { PaymentPayload } from "@x402/core/types";
import { keccak256 } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { createSkillTestMachine, echoSkill, fakeReads, manifestBytes, workerScript } from "../../../enclave/skill-base/test/helpers.ts";
import { configPath, envName, resolveConfig } from "../src/config.ts";
import { createLeakCounter, createReceiptStore } from "../src/ledger.ts";
import type { McpDeps } from "../src/mcp/server.ts";
import { createX402Payer } from "../src/payments.ts";
import { createFileSpendGuard } from "../src/spend.ts";
import { emptyWorld, fakeChain, fakeSigner, router } from "./fakes.ts";
import { tempDir } from "./helpers.ts";
import { call, connect } from "./mcpHarness.ts";

const API = "https://api.test";
const SKILL_URL = "https://skill.test";
const node = process.execPath;
// Remix's public test account #0: the payer (0.0.8001) the skill machine's mock directory knows. Not a secret.
const PAYER = privateKeyToAccount("0x503f38a9c967ed597e47fe25643985f032b072db8075426a92110f82df48dfcb");

const ECHO = `
import { readFileSync, writeFileSync } from "node:fs";
const [inDir, outDir] = process.argv.slice(2);
const job = JSON.parse(readFileSync(inDir + "/job.json", "utf8"));
const text = readFileSync(inDir + "/" + job.docs[0], "utf8");
if (text === "crash") process.exit(1);
writeFileSync(outDir + "/copy.txt", "copy of " + text);
`;

async function setup(options: { sellsCredits?: boolean; dropFirstAnswer?: boolean; breakFirstBody?: boolean } = {}) {
  const skill = echoSkill();
  const bytes = manifestBytes();
  const script = await workerScript(ECHO);
  const t = await createSkillTestMachine({ skill, commands: ({ inDir, outDir }) => ({ run: [node, script, inDir, outDir] }), reads: fakeReads({ manifestHash: skill.manifestHash }) });
  // the facilitator accepts the CLI's (fake) signed transfer, as Blocky402 accepts a real one
  const settled: PaymentPayload[] = [];
  let n = 0;
  t.facilitator.verify = async () => ({ isValid: true, payer: "0.0.8001" });
  t.facilitator.settle = async (payload, requirements) => {
    settled.push(payload);
    n++;
    return { success: true, transaction: `0.0.8001@1796900${String(100 + n)}.000000042`, network: requirements.network, payer: "0.0.8001" };
  };

  // the chain as the CLI reads it: the machine admitted for skill:echo-skill, its identity, the skill
  const role = "skill:echo-skill";
  const address = t.keys.address.toLowerCase() as `0x${string}`;
  const world = emptyWorld();
  world.accounts.set(t.machine.state.account!, address);
  world.agentWallets.set(String(t.machine.state.erc8004AgentId), address);
  world.admitted.set(`${address}|${role}`, { role, hpke: t.keys.hpkePublicKey as `0x${string}`, expiresAt: 4_102_444_800 });
  world.skills.set("echo-skill", {
    version: "1.0.0",
    status: "verified",
    creator: "0x00000000000000000000000000000000000c0de1",
    price: parseUsdc("0.05"),
    split: { creator: 8500, operator: 1000, platform: 500 },
    manifestHash: keccak256(bytes).toLowerCase() as `0x${string}`,
    packageHash: `0x${"22".repeat(32)}`,
    imageId: `0x${"33".repeat(32)}`,
    reportHash: `0x${"44".repeat(32)}`,
  });

  const creditCalls: string[] = [];
  const runs: number[] = [];
  let dropped = false;
  const machineFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname === "/v1/credits") {
      creditCalls.push(input instanceof Request ? input.method : (init?.method ?? "GET"));
      if (options.sellsCredits === false) return new Response("not found", { status: 404 });
    }
    const answer = await t.machine.app.fetch(input instanceof Request ? input : new Request(url, init));
    if (url.pathname === "/sealed/v1") runs.push(answer.status);
    // the line drops after the machine answered (and charged): the client never gets these bytes
    if (url.pathname === "/sealed/v1" && options.dropFirstAnswer && !dropped && answer.status === 200) {
      dropped = true;
      throw new TypeError("fetch failed: socket hang up");
    }
    // the headers arrive, then the line breaks halfway through the (charged) answer's body
    if (url.pathname === "/sealed/v1" && options.breakFirstBody && !dropped && answer.status === 200) {
      dropped = true;
      const whole = new Uint8Array(await answer.arrayBuffer());
      let sent = false;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent) return controller.error(new TypeError("terminated: other side closed"));
          sent = true;
          controller.enqueue(whole.subarray(0, whole.length >> 1));
        },
      });
      return new Response(body, { status: 200, headers: answer.headers });
    }
    return answer;
  }) as typeof globalThis.fetch;
  const store = (async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname === "/api/skills") return Response.json({ skills: [{ id: "echo-skill", version: "1.0.0", status: "verified", price: "0.05", summary: "Copies a text file.", machineUrl: SKILL_URL }] });
    if (url.pathname === "/api/skills/echo-skill/manifest") return new Response(bytes);
    return new Response("not found", { status: 404 });
  }) as typeof globalThis.fetch;
  const fetchFn = router([
    [API, store],
    [SKILL_URL, machineFetch],
  ]);

  const home = await tempDir();
  const config = await resolveConfig({ env: { HOME: home, [envName("CONFIG_DIR")]: join(home, "cfg"), [envName("API_URL")]: API }, home });
  const reads = fakeChain(world);
  const guard = createFileSpendGuard({ path: configPath(config.configDir, "spend"), caps: config.caps });
  const { signer } = fakeSigner("0.0.8001");
  const deps: McpDeps = {
    config,
    reads,
    fetch: fetchFn,
    getPayer: async () => ({
      payer: createX402Payer({ signer, guard, payToReads: reads, fetch: fetchFn }),
      address: PAYER.address.toLowerCase() as `0x${string}`,
      accountId: "0.0.8001",
      signMessage: (message: string) => PAYER.signMessage({ message }),
    }),
    guard,
    leaks: createLeakCounter(configPath(config.configDir, "leaks")),
    receipts: createReceiptStore(configPath(config.configDir, "receipts")),
    sendVote: async () => {
      throw new Error("no vote in this test");
    },
    accountInfo: async () => null,
    cwd: home,
  };
  const session = await connect(deps, null);
  expect((await call(session.client, "skill_add", { id: "echo-skill" })).structured.ok).toBe(true);
  const doc = async (text: string) => {
    const file = join(home, `${text}.txt`);
    await writeFile(file, text);
    return file;
  };
  return { t, session, settled, creditCalls, runs, doc, home, config, guard };
}

describe("skill_run pays with the machine's prepaid credit", () => {
  it("buys one credit at the registered price, then the run spends it: outputs written, receipt checked, one settlement", async () => {
    const s = await setup();
    const result = await call(s.session.client, "skill_run", { id: "echo-skill", files: [await s.doc("hello")] });
    expect(result.structured.ok).toBe(true);
    expect(result.structured["paid"]).toMatchObject({ amount: "0.05", via: "credit" });
    expect(result.structured["receipt"]).toMatchObject({ checked: true });
    const files = result.structured["files"] as Array<{ path: string }>;
    expect(await readFile(files[0]!.path, "utf8")).toBe("copy of hello");
    // one x402 payment in all: the credit's; the sealed run paid nothing more
    expect(s.creditCalls).toEqual(["POST", "POST"]);
    expect(s.settled).toHaveLength(1);
    // I11: the day's cap counts the credit once
    expect(await s.guard.spentToday()).toBe(parseUsdc("0.05"));
    await s.session.close();
  });

  it("a failed run does not spend the credit: the next run uses it, nothing is bought again", async () => {
    const s = await setup();
    const failed = await call(s.session.client, "skill_run", { id: "echo-skill", files: [await s.doc("crash")] });
    expect(failed.structured.ok).toBe(false);
    expect(failed.structured.error?.message).toMatch(/credit is kept for the next run/);
    expect(s.settled).toHaveLength(1);
    const kept = JSON.parse(await readFile(join(configPath(s.config.configDir, "skills"), "echo-skill", "credits.json"), "utf8")) as { credits: unknown[] };
    expect(kept.credits).toHaveLength(1);
    const ok = await call(s.session.client, "skill_run", { id: "echo-skill", files: [await s.doc("again")] });
    expect(ok.structured.ok).toBe(true);
    expect(s.settled).toHaveLength(1);
    const after = JSON.parse(await readFile(join(configPath(s.config.configDir, "skills"), "echo-skill", "credits.json"), "utf8")) as { credits: unknown[] };
    expect(after.credits).toHaveLength(0);
    await s.session.close();
  });

  it("an answer lost on the way is fetched again with the same bytes: served from the machine's kept answer, charged once", async () => {
    const s = await setup({ dropFirstAnswer: true });
    const result = await call(s.session.client, "skill_run", { id: "echo-skill", files: [await s.doc("hello")] });
    expect(result.structured.ok).toBe(true);
    expect(await readFile((result.structured["files"] as Array<{ path: string }>)[0]!.path, "utf8")).toBe("copy of hello");
    expect(s.runs).toEqual([200, 200]);
    expect(s.settled).toHaveLength(1);
    expect(s.t.machine.answersKept).toBe(1);
    await s.session.close();
  });

  it("an answer whose body breaks off during its download is fetched again with the same bytes, nothing more paid", async () => {
    const s = await setup({ breakFirstBody: true });
    const result = await call(s.session.client, "skill_run", { id: "echo-skill", files: [await s.doc("hello")] });
    expect(result.structured.ok).toBe(true);
    expect(await readFile((result.structured["files"] as Array<{ path: string }>)[0]!.path, "utf8")).toBe("copy of hello");
    expect(s.runs).toEqual([200, 200]);
    expect(s.settled).toHaveLength(1);
    await s.session.close();
  });

  it("paid per call too, a broken download is fetched again from the kept answer, never paid twice", async () => {
    const s = await setup({ sellsCredits: false, breakFirstBody: true });
    const result = await call(s.session.client, "skill_run", { id: "echo-skill", files: [await s.doc("hello")] });
    expect(result.structured.ok).toBe(true);
    expect(result.structured["paid"]).toMatchObject({ via: "per-call" });
    expect(s.settled).toHaveLength(1);
    expect(await s.guard.spentToday()).toBe(parseUsdc("0.05"));
    await s.session.close();
  });

  it("a machine that sells no credit (an older image) is paid per call, as before", async () => {
    const s = await setup({ sellsCredits: false });
    const result = await call(s.session.client, "skill_run", { id: "echo-skill", files: [await s.doc("hello")] });
    expect(result.structured.ok).toBe(true);
    expect(result.structured["paid"]).toMatchObject({ amount: "0.05", via: "per-call" });
    expect(s.settled).toHaveLength(1);
    await s.session.close();
  });
});
