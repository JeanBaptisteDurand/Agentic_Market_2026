// La vraie IA du chat contre une fausse passerelle aux vrais formats (test/fakeGateway.ts) : le tour complet scellé →
// ouvert → réponse scellée → ouverte, le reçu (bon et mauvais signataire), les outils, la vérification de la passerelle
// sur Hedera (admise, pas admise, adresse différente, relais en panne), chaque refus du lanceur, et le repli sur le script.
import { describe, expect, it } from "vitest";
import { AI_SIZE_UNIT_BYTES, DEFAULT_HPKE_INFO, aiSizeUnits, buildReceipt, hashBody, openRequest, signReceipt } from "@am/sdk";
import { toHex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { AiError, MAX_TOOL_ROUNDS, REGISTRY_ADDRESS, answerOrScript, answersLeftToday, createAiChat, longZeroAddress, failureLine, parseAiHealth, plainText, type AiChatDeps } from "@/ai/chat";
import { SEALED_AAD, checkReceipt, padToUnits, prepareSeal, sealInner } from "@/ai/sealed";
import { readFolder } from "@/ai/folder";
import { snapshotWorkspace } from "@/ai/workspace";
import type { FileHost } from "@/ai/fileTools";
import { createChangeBook } from "@/ai/changes";
import { fakeDir } from "./fakeDir";
import type { ToolHost } from "@/ai/tools";
import { toServices } from "@/data/live";
import { parseLedger, parseMachines, parseSkills } from "@/data/indexer";
import { replyTo } from "@/data/market";
import { aiHealth, createFakeGateway, fakeRelayAnswer, type FakeAnswer, type FakeGateway } from "./fakeGateway";
import { NOW, ledger, machines, skills } from "./fixtures";

type Over = {
  health?: (gw: FakeGateway) => { status: number; body: unknown; headers?: Record<string, string> };
  /** the relay's answer to `POST /demo-runner/ai/credit` (the fake gateway and the chat's request at hand) */
  credit?: (gw: FakeGateway, asked: { bodySha256: string; sealedBytes: number; enc: string }) => { status: number; body: unknown; headers?: Record<string, string> } | undefined | Promise<{ status: number; body: unknown; headers?: Record<string, string> } | undefined>;
  sealed?: () => Response | "throw" | undefined;
  /** the sealed post waits until its signal aborts (Esc while the gateway answers) */
  sealedHangs?: boolean;
  /** the sealed posts from this one on (0 = the first) wait until their signal aborts */
  sealedHangsFrom?: number;
  admitted?: boolean;
  relayDown?: boolean;
  machinesAddress?: string;
  registry?: string;
};

/** Le site (indexeur, lanceur) et les relais publics, autour d'une fausse passerelle. */
async function world(answer?: FakeAnswer, over: Over = {}) {
  const gw = await createFakeGateway({ answer, now: () => NOW });
  const calls: string[] = [];
  const sent: Uint8Array[] = [];
  /** The bodies of `POST /demo-runner/ai/credit`, as the chat sent them. */
  const credits: Array<{ bodySha256: string; sealedBytes: number; enc: string }> = [];
  let sealedPosts = 0;
  const mach = structuredClone(machines) as typeof machines & { registry: { address: string } };
  mach.registry.address = over.registry ?? REGISTRY_ADDRESS;
  const inf = mach.machines.find((x) => x.role === "inference")!;
  inf.address = over.machinesAddress ?? gw.address;
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  const fetch: AiChatDeps["fetch"] = async (url, init) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url === "/demo-runner/ai/health") { const h = over.health?.(gw) ?? { status: 200, body: aiHealth(gw.address) }; return json(h.status, h.body, h.headers); }
    if (url === "/api/machines") return json(200, mach);
    if (url === "/demo-runner/ai/credit") {
      const asked = JSON.parse(String(init?.body)) as { bodySha256: string; sealedBytes: number; enc: string };
      const o = await over.credit?.(gw, asked);
      if (o) return json(o.status, o.body, o.headers);
      credits.push(asked);
      return json(200, await gw.credit(asked));
    }
    if (url === "/demo-runner/ai/sealed") {
      if (over.sealedHangs || (over.sealedHangsFrom !== undefined && sealedPosts++ >= over.sealedHangsFrom)) return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
      const o = over.sealed?.();
      if (o === "throw") throw new TypeError("network down");
      if (o) return o;
      const bytes = new Uint8Array(init?.body as Uint8Array);
      sent.push(bytes);
      const r = await gw.sealed(bytes);
      return new Response(r.body as Uint8Array<ArrayBuffer>, { status: r.status, headers: r.headers });
    }
    return json(404, { error: "not found" });
  };
  const relayFetch: AiChatDeps["relayFetch"] = async (_url, init) => {
    if (over.relayDown) throw new TypeError("relay unreachable");
    const reply = fakeRelayAnswer(JSON.parse(String(init?.body)), { registry: REGISTRY_ADDRESS, address: gw.address, hpkeHex: gw.hpkeHex, admitted: over.admitted ?? true, expiresAt: Math.floor(NOW / 1000) + 86_400 });
    return new Response(JSON.stringify(reply), { status: 200, headers: { "content-type": "application/json" } });
  };
  const chat = createAiChat({ fetch, relayFetch, now: () => NOW });
  return { gw, chat, calls, sent, credits };
}

const m = parseMachines(machines);
const catalog = { services: toServices(parseSkills(skills), m, parseLedger(ledger)), agents: [], ok: true };
const ask = (question: string, extra: Partial<Parameters<ReturnType<typeof createAiChat>["ask"]>[0]> = {}) => ({ question, history: [], folder: null, catalog, tools: null, ...extra });
const file = (path: string, text: string) => { const b = new Blob([text]); return { name: path, size: b.size, webkitRelativePath: path, slice: (a?: number, z?: number) => b.slice(a, z) }; };

describe("a sealed question, end to end", () => {
  it("seals in the browser to the admitted key, the gateway opens it, and its sealed answer opens here with a checked receipt", async () => {
    const { gw, chat, calls, sent, credits } = await world();
    const folder = await readFolder([file("proj/secret-plan.md", "The launch codename is BLUEWHALE.")]);
    const a = await chat.ask(ask("What is in my folder?", { folder }));
    expect(a.text).toBe("Your folder is a small TypeScript project.");
    expect(a.proof).toMatchObject({ gateway: gw.address, receipts: 1, units: 1, amountUsdc: "0.015", model: "deepseek/deepseek-v4.1-flash-1017", ledgerTopic: "0.0.11735961" });
    expect(a.proof.receiptHash).toMatch(/^0x[0-9a-f]{64}$/);
    // the gateway read the very body the credit's hash names, with the folder in the system message
    expect(gw.seen).toHaveLength(1);
    expect(gw.seen[0].bodySha256Checked).toBe(true);
    // the credit was asked for this question's HPKE context, and the question sealed with that same context:
    // the enc sent with the credit request is the head of the sealed bytes, and the proof v2 checks against it
    expect(credits).toHaveLength(1);
    expect(credits[0].enc).toMatch(/^0x[0-9a-f]{64}$/);
    expect(toHex(sent[0].subarray(0, 32))).toBe(credits[0].enc);
    expect(gw.seen[0].enc).toBe(credits[0].enc);
    expect(gw.seen[0].proofChecked).toBe(true);
    const inner = gw.seen[0].inner as { path: string; headers: Record<string, string>; body: { messages: Array<{ content: string }>; max_tokens: number } };
    expect(inner.path).toBe("/v1/chat/completions");
    expect(Object.keys(inner.headers).sort()).toEqual(["x-credit-proof", "x-credit-token"]);
    expect(inner.body.max_tokens).toBe(6000);
    expect(inner.body.messages[0].content).toContain("BLUEWHALE");
    // our relay saw ciphertext only: neither the question nor the folder
    const relayed = new TextDecoder("utf-8", { fatal: false }).decode(sent[0]);
    expect(relayed).not.toContain("BLUEWHALE");
    expect(relayed).not.toContain("What is in my folder");
    expect(calls).toEqual(["GET /demo-runner/ai/health", "GET /api/machines", "POST /demo-runner/ai/credit", "POST /demo-runner/ai/sealed"]);
  });

  it("opens a new HPKE context for every paid answer: one credit per enc, each answer sealed with the context its credit names", async () => {
    const services: ToolHost = { services: () => catalog.services, agents: () => [], machines: async () => m, receipts: async () => [], runTrapped: async () => ({ ran: true, bytesLeaked: 0, attackerReceived: 0 }) };
    const twice: FakeAnswer = (_body, round) => round === 0
      ? { choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "list_services", arguments: "{}" } }] } }] }
      : { choices: [{ message: { role: "assistant", content: "Done." } }] };
    const w = await world(twice);
    const a = await w.chat.ask(ask("What can I buy?", { tools: services }));
    expect(a.proof.receipts).toBe(2);
    expect(w.credits).toHaveLength(2);
    expect(w.credits[0].enc).not.toBe(w.credits[1].enc);
    expect(w.sent.map((b) => toHex(b.subarray(0, 32)))).toEqual(w.credits.map((c) => c.enc));
    expect(w.gw.seen.map((x) => x.proofChecked)).toEqual([true, true]);
  });

  it("pads a question with spaces after its JSON to the units its credit names (the estimate crossed a 1 MB + 16 KiB boundary)", async () => {
    const gw = await createFakeGateway();
    const sealer = await prepareSeal(gw.hpkeHex);
    const body = { model: "deepseek/deepseek-v4.1-flash-1017", messages: [{ role: "user", content: "a question just under the boundary" }] };
    // the runner counted 2 units (its estimate is above the true size), the question alone takes 1
    const credit = await gw.credit({ bodySha256: hashBody(JSON.stringify(body)), sealedBytes: AI_SIZE_UNIT_BYTES + 100, enc: sealer.enc });
    expect(credit.units).toBe(2);
    const inner = { v: 1 as const, method: "POST" as const, path: "/v1/chat/completions", headers: { "x-credit-token": credit.token, "x-credit-proof": credit.proof }, body };
    const message = await sealer.seal(inner, credit.units);
    expect(message.sealed.message.length).toBe(AI_SIZE_UNIT_BYTES + 1);
    expect(aiSizeUnits(message.sealed.message.length)).toBe(2);
    // the gateway reads the same request (JSON allows the spaces), and its receipt covers the padded bytes
    const opened = await openRequest(gw.hpke, message.sealed.message, { info: DEFAULT_HPKE_INFO, aad: SEALED_AAD });
    expect(JSON.parse(new TextDecoder().decode(opened.plaintext))).toEqual(inner);
    const answer = await gw.sealed(message.sealed.message);
    expect(answer.status).toBe(200);
    expect(gw.seen[0].proofChecked).toBe(true);
    // one unit, or already long enough: unchanged
    const small = new TextEncoder().encode("{}");
    expect(padToUnits(small, 1)).toBe(small);
    expect(padToUnits(small, undefined)).toBe(small);
    const long = new Uint8Array(AI_SIZE_UNIT_BYTES);
    expect(padToUnits(long, 2)).toBe(long);
    // a context seals once
    await expect(sealer.seal(inner, 1)).rejects.toThrow();
  });

  it("checks the gateway on Hedera once, then reuses it for 5 minutes", async () => {
    const { chat, calls } = await world();
    await chat.ask(ask("one"));
    await chat.ask(ask("two"));
    expect(calls.filter((c) => c === "GET /api/machines")).toHaveLength(1);
  });

  it("runs the model's tools in the browser, one paid answer per round, 8 paid answers at most", async () => {
    const services: ToolHost = { services: () => catalog.services, agents: () => [], machines: async () => m, receipts: async () => [], runTrapped: async () => ({ ran: true, bytesLeaked: 0, attackerReceived: 0 }) };
    const shown: string[] = [];
    const once: FakeAnswer = (body, round) => round === 0
      ? { choices: [{ message: { role: "assistant", content: null, reasoning_content: "let me look", tool_calls: [{ id: "c1", type: "function", function: { name: "list_services", arguments: "{}" } }] } }] }
      : { choices: [{ message: { role: "assistant", content: `**${(body.messages.at(-1)?.content as string).length > 10 ? "Four" : "?"} services** are listed.` } }] };
    const w = await world(once);
    const a = await w.chat.ask(ask("What can I buy?", { tools: services, onTool: (s) => shown.push(s.shown) }));
    expect(a.text).toBe("Four services are listed.");
    expect(a.proof.receipts).toBe(2);
    expect(a.proof.amountUsdc).toBe("0.03");
    expect(shown).toEqual(["read the 4 services listed now"]);
    const second = w.gw.seen[1].inner as { body: { messages: Array<{ role: string; tool_call_id?: string; reasoning_content?: string }> } };
    expect(second.body.messages.slice(-2).map((x) => x.role)).toEqual(["assistant", "tool"]);
    expect(second.body.messages.at(-2)?.reasoning_content).toBe("let me look");
    expect(second.body.messages.at(-1)?.tool_call_id).toBe("c1");

    const always: FakeAnswer = () => ({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "c", type: "function", function: { name: "list_agents", arguments: "{}" } }] } }] });
    const w2 = await world(always);
    const b = await w2.chat.ask(ask("loop", { tools: services }));
    // 6 : chaque tour est une réponse payée de plus, sous les plafonds horaires (revue de #128, F4)
    expect(MAX_TOOL_ROUNDS).toBe(6);
    expect(w2.gw.rounds()).toBe(MAX_TOOL_ROUNDS);
    expect((w2.gw.seen.at(-1)?.inner as { body: { tool_choice: string } }).body.tool_choice).toBe("none");
    expect(b.text).toContain("more steps");
  });

  it("runs the trapped demo at most once per conversation", async () => {
    let runs = 0;
    const host: ToolHost = { services: () => [], agents: () => [], machines: async () => m, receipts: async () => [], runTrapped: async () => { runs++; return { ran: true }; } };
    const twice: FakeAnswer = (_b, round) => round < 2
      ? { choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: `r${round}`, type: "function", function: { name: "run_trapped_demo", arguments: "{}" } }] } }] }
      : { choices: [{ message: { role: "assistant", content: "Done." } }] };
    const w = await world(twice);
    const state = { trapUsed: false };
    await w.chat.ask(ask("run it twice", { tools: host, toolState: state }));
    expect(runs).toBe(1);
    expect(state.trapUsed).toBe(true);
  });
});

describe("a coding question in a writable folder", () => {
  const call = (id: string, name: string, args: unknown) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
  const reply = (...tool_calls: unknown[]) => ({ choices: [{ message: { role: "assistant", content: null, tool_calls } }] });

  it("reads, proposes an edit, waits for the visitor's choice, and tells the model what they chose", async () => {
    const d = fakeDir("proj", { src: { "main.ts": "export const main = () => 42;\n" }, "README.md": "# proj\n" });
    const steps: FakeAnswer = (body, round) => {
      if (round === 0) return reply(call("r1", "read_file", { path: "src/main.ts" }));
      if (round === 1) return reply(call("e1", "edit_file", { path: "src/main.ts", old_string: "42", new_string: "43" }), call("w1", "write_file", { path: "NOTES.md", content: "n\n" }));
      const results = body.messages.filter((x) => x.role === "tool").map((x) => JSON.parse(String(x.content)) as { applied?: boolean });
      return { choices: [{ message: { role: "assistant", content: `Done: ${results.filter((r) => r.applied === true).length} applied, ${results.filter((r) => r.applied === false).length} skipped.` } }] };
    };
    const w = await world(steps);
    const book = createChangeBook({ root: () => d });
    const seenCards: string[] = [];
    const files: FileHost = {
      root: d,
      decide: async (ps) => {
        const { batch, decided } = book.propose(ps);
        // nothing is written before the visitor's click
        expect((d.tree.src as Record<string, string>)["main.ts"]).toContain("42");
        const [a, b] = book.list(batch);
        seenCards.push(...book.list(batch).map((c) => c.proposal.path));
        await book.apply(a.key);
        book.skip(b.key);
        return decided;
      },
    };
    const rounds: number[] = [];
    const shown: string[] = [];
    const folder = await snapshotWorkspace(d);
    const a = await w.chat.ask(ask("Make main return 43", { folder, files, onRound: (n) => rounds.push(n), onTool: (x) => shown.push(x.shown) }));
    expect(a.text).toBe("Done: 1 applied, 1 skipped.");
    expect(a.proof.receipts).toBe(3);
    expect(rounds).toEqual([1, 2, 3]);
    expect(seenCards).toEqual(["src/main.ts", "NOTES.md"]);
    expect((d.tree.src as Record<string, string>)["main.ts"]).toBe("export const main = () => 43;\n");
    expect(d.tree["NOTES.md"]).toBeUndefined();
    expect(shown).toEqual(["read src/main.ts", "changed src/main.ts (applied by you)", "did not change NOTES.md (skipped by you)"]);
    // the file tools and the folder's tree went with the question
    const first = w.gw.seen[0].inner as { body: { tools: Array<{ function: { name: string } }>; messages: Array<{ content: string }> } };
    expect(first.body.tools.map((t) => t.function.name)).toEqual(expect.arrayContaining(["list_files", "read_file", "write_file", "edit_file"]));
    expect(first.body.messages[0].content).toContain("touches the disk only when they click Apply");
  });

  it("stops after the answers already paid when the hour's questions run out, and says so", async () => {
    const d = fakeDir("proj", { "a.ts": "1\n" });
    let credits = 0;
    const loop: FakeAnswer = () => reply(call("l", "list_files", {}));
    const w = await world(loop, { credit: () => (++credits > 2 ? { status: 429, body: { error: "8 questions per visitor per hour (a question over 1 MB counts twice): try again later" }, headers: { "retry-after": "600" } } : undefined) });
    const a = await w.chat.ask(ask("loop", { folder: await snapshotWorkspace(d), files: { root: d, decide: async () => [] } }));
    expect(a.proof.receipts).toBe(2);
    expect(a.text).toContain("I stopped after 2 sealed answers");
  });
});

describe("the receipt", () => {
  it("passes when the admitted gateway signed it for our payer and our request, and fails for another signer", async () => {
    const machine = privateKeyToAccount(generatePrivateKey());
    const other = privateKeyToAccount(generatePrivateKey());
    const payer = "0x00000000000000000000000000000000007e1a5b";
    const { deriveHpkeKeyPair } = await import("@am/sdk");
    const kp = await deriveHpkeKeyPair(new Uint8Array(32).fill(7));
    const sent = await sealInner(`0x${Array.from(kp.publicKey, (b) => b.toString(16).padStart(2, "0")).join("")}`, { v: 1, method: "POST", path: "/v1/chat/completions", headers: {}, body: { q: 1 } });
    const make = (signer: typeof machine, over: Partial<Parameters<typeof buildReceipt>[0]> = {}) =>
      signReceipt(buildReceipt({ role: "inference", payer, amount: 15_000n, payment: "credit:0123456789abcdef-1u", requestHash: hashBody(sent.plaintext), responseHash: hashBody("{}"), ...over }), signer);
    const expected = { signer: machine.address, payer, sent, sentBody: { q: 1 } };
    expect((await checkReceipt(await make(machine), expected)).ok).toBe(true);
    const wrong = await checkReceipt(await make(other), expected);
    expect(wrong).toEqual({ ok: false, reason: "the receipt is not signed by the expected machine key" });
    expect(await checkReceipt(await make(machine, { role: "skill:video-cut", skillVersion: "1.0.0" }), expected)).toMatchObject({ ok: false });
    expect(await checkReceipt(await make(machine, { payer: other.address }), expected)).toMatchObject({ ok: false, reason: "the receipt names another payer than our demo account" });
    expect(await checkReceipt(await make(machine, { requestHash: hashBody("other") }), expected)).toMatchObject({ ok: false, reason: "the receipt is not for the question we sent" });
    expect(await checkReceipt({ not: "a receipt" }, expected)).toMatchObject({ ok: false });
    // the demo account under its long-zero form is our payer too
    const longZero = longZeroAddress("0.0.11735547");
    expect(longZero).toBe("0x0000000000000000000000000000000000b311fb");
    expect((await checkReceipt(await make(machine, { payer: longZero }), { ...expected, payer: [payer, longZero] })).ok).toBe(true);
  });
});

describe("the gateway check on Hedera", () => {
  it("refuses a gateway EnclaveRegistry does not admit now, and seals nothing", async () => {
    const w = await world(undefined, { admitted: false });
    await expect(w.chat.ask(ask("hi"))).rejects.toMatchObject({ kind: "unverified", message: "EnclaveRegistry on Hedera says this gateway is not admitted now" });
    expect(w.calls).not.toContain("POST /demo-runner/ai/credit");
  });

  it("refuses when our relay names another gateway than the admitted one the indexer lists", async () => {
    const w = await world(undefined, { machinesAddress: "0x1111111111111111111111111111111111111111" });
    await expect(w.chat.ask(ask("hi"))).rejects.toMatchObject({ kind: "unverified", message: "the gateway our relay pays is not the admitted one our indexer lists" });
  });

  it("refuses when the indexer names another registry than the site's deployment", async () => {
    const w = await world(undefined, { registry: "0x0000000000000000000000000000000000b31231" });
    await expect(w.chat.ask(ask("hi"))).rejects.toMatchObject({ kind: "unverified" });
  });

  it("refuses when the public relays are down, and says why", async () => {
    const w = await world(undefined, { relayDown: true });
    const e = await w.chat.ask(ask("hi")).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(AiError);
    expect(failureLine(e, null)).toBe("I did not seal your question: Hedera's public relays did not answer from this browser, so the gateway could not be checked. Nothing was sent or paid. I answer from my script.");
  });

  it("refuses a credit whose units are not this question's size, right away: nothing padded, sealed or sent (review of #138, item 4)", async () => {
    // the relay counts aiSizeUnits(sealedBytes): this question takes 1; 2 would pad it to 1 MB, a huge count would throw a RangeError
    for (const units of [2, 3, 2 ** 40]) {
      const w = await world(undefined, { credit: async (gw, asked) => ({ status: 200, body: { ...(await gw.credit(asked)), units } }) });
      const e = await w.chat.ask(ask("hi")).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(AiError);
      expect(e).toMatchObject({ kind: "refused", message: `our relay's credit is for ${units} size units, this question takes 1: nothing was sealed or sent` });
      expect(failureLine(e, null)).toBe(`The private AI did not answer: our relay's credit is for ${units} size units, this question takes 1: nothing was sealed or sent. I answer from my script.`);
      expect(w.calls).not.toContain("POST /demo-runner/ai/sealed");
      expect(w.sent).toHaveLength(0);
    }
    // a question of 2 units (over 1 MB + 16 KiB sealed) with a credit for 1: refused the same way
    const w = await world(undefined, { credit: async (gw, asked) => ({ status: 200, body: { ...(await gw.credit(asked)), units: 1 } }) });
    await expect(w.chat.ask(ask("x".repeat(1_030_000)))).rejects.toMatchObject({ kind: "refused", message: "our relay's credit is for 1 size unit, this question takes 2: nothing was sealed or sent" });
    expect(w.sent).toHaveLength(0);
  });

  it("a relay that says this page is older than the chat (a page loaded before the proof v2): the line shows its words as they are", async () => {
    const w = await world(undefined, { credit: () => ({ status: 400, body: { error: "this page is older than the chat: reload it" } }) });
    const e = await w.chat.ask(ask("hi")).catch((x: unknown) => x);
    expect(failureLine(e, null)).toBe("The private AI did not answer: this page is older than the chat: reload it. I answer from my script.");
  });

  it("refuses a credit issued for another gateway", async () => {
    const w = await world(undefined, { credit: () => ({ status: 200, body: { token: `${"t".repeat(8)}.sig`, proof: `0x${"1".repeat(130)}`, packId: "p", payer: "0x00000000000000000000000000000000007e1a5b", model: "deepseek/deepseek-v4.1-flash-1017", units: 1, gateway: { address: "0x2222222222222222222222222222222222222222" } } }) });
    await expect(w.chat.ask(ask("hi"))).rejects.toMatchObject({ kind: "unverified", message: "the credit is for another gateway than the one admitted on Hedera" });
    expect(w.calls).not.toContain("POST /demo-runner/ai/sealed");
  });
});

describe("the relay's refusals", () => {
  it("429: N sealed answers an hour from here (one per tool round), try again in …", async () => {
    const w = await world(undefined, { credit: () => ({ status: 429, body: { error: "8 questions per visitor per hour: try again later" }, headers: { "retry-after": "720" } }) });
    const e = await w.chat.ask(ask("hi")).catch((x: unknown) => x);
    expect(e).toMatchObject({ kind: "rate", retryAfter: 720 });
    // le plafond compte les réponses scellées, pas les questions (revue de #128, F4)
    expect(failureLine(e, w.chat.lastHealth())).toBe("Sealy can give 8 sealed answers an hour from here (one per tool round, so a coding question can take several), and this hour's are used: try again in 12 min. I answer from my script.");
  });

  it("503: today's demo budget is spent, or the AI is off", async () => {
    const spent = await world(undefined, { credit: () => ({ status: 503, body: { error: "the demo's AI budget for today is spent" } }) });
    const e = await spent.chat.ask(ask("hi")).catch((x: unknown) => x);
    expect(e).toMatchObject({ kind: "budget" });
    expect(failureLine(e, null)).toContain("Today's demo budget for the private AI is spent");
    const off = await world(undefined, { health: () => ({ status: 200, body: { ok: true, configured: false, model: null, gateway: null, today: { spentUsdc: "0", capUsdc: "0.75" }, perClient: { max: 8, windowSeconds: 3600 } } }) });
    await expect(off.chat.ask(ask("hi"))).rejects.toMatchObject({ kind: "off" });
    const missing = await world(undefined, { health: () => ({ status: 404, body: { error: "not found" } }) });
    await expect(missing.chat.ask(ask("hi"))).rejects.toMatchObject({ kind: "off" });
  });

  it("402 with X-Credit-Refused: the gateway refused the credit, nothing charged to the visitor", async () => {
    const w = await world(undefined, { sealed: () => new Response(JSON.stringify({ error: "payment required" }), { status: 402, headers: { "x-credit-refused": "credit pack used up" } }) });
    await expect(w.chat.ask(ask("hi"))).rejects.toMatchObject({ kind: "refused", message: "the gateway refused our demo account's credit (credit pack used up); nothing was charged to you" });
  });

  it("504: the gateway took too long", async () => {
    const w = await world(undefined, { sealed: () => new Response(JSON.stringify({ error: "timeout" }), { status: 504 }) });
    const e = await w.chat.ask(ask("hi")).catch((x: unknown) => x);
    expect(e).toMatchObject({ kind: "timeout" });
    expect(failureLine(e, null)).toBe("The gateway took too long (more than 100 seconds). I answer from my script.");
  });

  it("a broken line: the same bytes once more, then an honest failure", async () => {
    let n = 0;
    const flaky = await world(undefined, { sealed: () => (n++ === 0 ? "throw" : undefined) });
    await expect(flaky.chat.ask(ask("hi"))).resolves.toMatchObject({ text: "Your folder is a small TypeScript project." });
    const down = await world(undefined, { sealed: () => "throw" });
    await expect(down.chat.ask(ask("hi"))).rejects.toMatchObject({ kind: "relay" });
  });

  it("an unpaid error answer of the gateway (inner 503) is said as such", async () => {
    const w = await world(undefined, { sealed: () => new Response(JSON.stringify({ error: "the model provider is not verified now" }), { status: 503 }) });
    await expect(w.chat.ask(ask("hi"))).rejects.toMatchObject({ kind: "gateway", message: "the model provider is not verified now" });
  });
});

describe("the fallback to Sealy's script", () => {
  it("gives the honest line and the scripted reply when the AI fails, the AI's answer otherwise", async () => {
    const w = await world(undefined, { relayDown: true });
    const ctx = { services: catalog.services, agents: [], ok: true, installCommand: "x" };
    const o = await answerOrScript(() => w.chat.ask(ask("Find a skill that cuts videos")), () => replyTo("Find a skill that cuts videos", ctx));
    expect(o.kind).toBe("script");
    if (o.kind === "script") {
      expect(o.line.endsWith("I answer from my script.")).toBe(true);
      expect(o.reply.card).toBe("video-cut");
    }
    const ok = await world();
    const o2 = await answerOrScript(() => ok.chat.ask(ask("hi")), () => replyTo("hi", ctx));
    expect(o2.kind).toBe("ai");
  });

  it("never lets an unknown error escape", async () => {
    const o = await answerOrScript(() => Promise.reject(new Error("boom")), () => "script");
    expect(o).toEqual({ kind: "script", line: "The private AI could not answer: something went wrong in this page. I answer from my script.", reply: "script" });
  });
});

describe("the relay's status", () => {
  it("reads /ai/health and counts today's answers left", async () => {
    const h = parseAiHealth(aiHealth("0x1111111111111111111111111111111111111111"))!;
    expect(h.payer?.account).toBe("0.0.11735547");
    expect(answersLeftToday(h)).toBe(30);
    expect(answersLeftToday({ ...h, today: { spentUsdc: "0.75", capUsdc: "0.75" } })).toBe(0);
    expect(parseAiHealth({ ok: false })).toBeNull();
    // without `payer` and `unitUsdc` (the relay's first version): the flash unit price
    const bare = parseAiHealth({ ok: true, configured: true, model: "m", gateway: null, today: { spentUsdc: "0", capUsdc: "0.75" }, perClient: { max: 8, windowSeconds: 3600 } })!;
    expect(bare.unitUsdc).toBe("0.015");
    expect(bare.payer).toBeNull();
  });

  it("the answer is plain text", () => {
    expect(plainText("## Title\n**Bold** and __this__\n* item\n\n\n\nend")).toBe("Title\nBold and this\n- item\n\nend");
  });
});

describe("Esc, the plan and the coding tools in a question", () => {
  const call = (id: string, name: string, args: unknown) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
  const reply = (content: string | null, ...tool_calls: unknown[]) => ({ choices: [{ message: { role: "assistant", content, ...(tool_calls.length ? { tool_calls } : {}) } }] });

  it("stops the tool rounds at Esc: the paid answers are kept and said, no more is asked", async () => {
    const d = fakeDir("proj", { "a.ts": "// TODO\n" });
    const loop: FakeAnswer = () => reply("Let me look.", call("g", "grep", { pattern: "TODO" }));
    const w = await world(loop);
    const ctl = new AbortController();
    const rows: string[] = [];
    const said: string[] = [];
    const a = await w.chat.ask(ask("find the todos", { folder: await snapshotWorkspace(d), files: { root: d, decide: async () => [] }, signal: ctl.signal, onText: (t) => said.push(t), onTool: (r) => { rows.push(`${r.tool} ${r.arg} · ${r.summary}`); ctl.abort(); } }));
    expect(a.stopped).toBe(true);
    expect(a.proof.receipts).toBe(1);
    expect(w.gw.rounds()).toBe(1);
    expect(rows).toEqual(["grep TODO · 1 match in 1 file"]);
    expect(said).toEqual(["Let me look."]);
    expect(a.text).toMatch(/^Stopped by you after 1 sealed answer/);
  });

  it("Esc during a later tool of the same answer: the write proposed before it is skipped, with no card (review of #128, F1)", async () => {
    const d = fakeDir("proj", { "a.ts": "// TODO\nconst a = 1;\n" });
    const ctl = new AbortController();
    let armed = false;
    // grep liste le dossier : Esc tombe pendant ce listage, après la proposition d'écriture de la même réponse
    const dir = { ...d, values: () => { if (armed) ctl.abort(); return d.values(); } };
    const folder = await snapshotWorkspace(dir);
    armed = true;
    const both: FakeAnswer = (_b, round) => round === 0 ? reply(null, call("e", "edit_file", { path: "a.ts", old_string: "const a = 1;", new_string: "const a = 2;" }), call("g", "grep", { pattern: "TODO" })) : reply("Done.");
    const w = await world(both);
    let decides = 0;
    const rows: string[] = [];
    const files: FileHost = { root: dir, decide: async (ps) => { decides++; return ps.map(() => ({ choice: "applied" as const })); } };
    const a = await w.chat.ask(ask("fix it", { folder, files, signal: ctl.signal, onTool: (r) => rows.push(`${r.tool} · ${r.summary}`) }));
    expect(decides).toBe(0);
    expect(a.stopped).toBe(true);
    expect(w.gw.rounds()).toBe(1);
    expect(d.tree["a.ts"]).toBe("// TODO\nconst a = 1;\n");
    expect(rows.find((x) => x.startsWith("edit_file"))).toMatch(/skipped by you/);
  });

  it("Esc while a later round is on its way: says that round may still be paid (review of #128, F7)", async () => {
    let n = 0;
    const ctl = new AbortController();
    const services: ToolHost = { services: () => [], agents: () => [], machines: async () => m, receipts: async () => [], runTrapped: async () => ({ ran: true }) };
    const w = await world(() => reply(null, call(`s${n++}`, "list_services", {})), { sealedHangsFrom: 1 });
    const asked = w.chat.ask(ask("q", { tools: services, signal: ctl.signal }));
    // Esc once the second round is on its way (its credit asked), not after a fixed time: a busy CI runner was slower
    for (let i = 0; i < 400 && w.credits.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 20));
    ctl.abort();
    const a = await asked;
    expect(a.stopped).toBe(true);
    expect(a.proof.receipts).toBe(1);
    expect(a.text).toContain("the next one was already on its way, so it may still be paid by our shared test wallet");
    expect(a.text).not.toContain("nothing more was asked or paid");
  });

  it("an answer that arrives after Esc does not run its tools", async () => {
    const ctl = new AbortController();
    let ran = 0;
    const services: ToolHost = { services: () => { ran++; return []; }, agents: () => [], machines: async () => m, receipts: async () => [], runTrapped: async () => ({ ran: true }) };
    const w = await world(() => { ctl.abort(); return reply(null, call("s", "list_services", {})); });
    const a = await w.chat.ask(ask("q", { tools: services, signal: ctl.signal }));
    expect(a.stopped).toBe(true);
    expect(ran).toBe(0);
    expect(a.proof.receipts).toBe(1);
  });

  it("Esc while the gateway answers the first question: nothing shown, no script, said as stopped", async () => {
    const w = await world(undefined, { sealedHangs: true });
    const ctl = new AbortController();
    const pending = answerOrScript(() => w.chat.ask(ask("q", { signal: ctl.signal })), () => "script");
    // Esc once the credit is asked and the sealed question is on its way, not after a fixed time: a busy CI runner was slower
    for (let i = 0; i < 400 && w.credits.length < 1; i++) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 20));
    ctl.abort();
    const o = await pending;
    // le crédit était donné : la réponse en route peut encore être payée, et la phrase le dit (revue de #128, F7)
    expect(o).toEqual({ kind: "stopped", line: "Stopped by you before any sealed answer came back: nothing is shown. The answer on its way may still be paid by our shared test wallet." });
    const before = new AbortController();
    before.abort();
    await expect(w.chat.ask(ask("q", { signal: before.signal }))).rejects.toMatchObject({ kind: "stopped" });
  });

  it("keeps the plan the model writes, shows it, and gives it back to the next question", async () => {
    const d = fakeDir("proj", { "a.ts": "1\n" });
    const steps: FakeAnswer = (_b, round) => round === 0 ? reply(null, call("p", "update_plan", { steps: [{ text: "Read a.ts", status: "done" }, { text: "Fix it", status: "in_progress" }] })) : reply("Planned.");
    const w = await world(steps);
    let plan: Array<{ text: string; status: string }> = [];
    const rows: string[] = [];
    const host = { get: () => plan as never, set: (p: never[]) => { plan = p; } };
    await w.chat.ask(ask("fix it", { folder: await snapshotWorkspace(d), files: { root: d, decide: async () => [] }, plan: host, onTool: (r) => rows.push(`${r.tool} ${r.arg} · ${r.summary}`) }));
    expect(plan).toEqual([{ text: "Read a.ts", status: "done" }, { text: "Fix it", status: "in_progress" }]);
    expect(rows).toEqual(["update_plan 2 steps · 1/2 done"]);
    const first = w.gw.seen[0].inner as { body: { tools: Array<{ function: { name: string } }> } };
    expect(first.body.tools.map((t) => t.function.name)).toEqual(["list_files", "glob", "grep", "read_file", "write_file", "edit_file", "update_plan"]);
    await w.chat.ask(ask("go on", { folder: await snapshotWorkspace(d), files: { root: d, decide: async () => [] }, plan: host }));
    const next = w.gw.seen.at(-1)?.inner as { body: { messages: Array<{ content: string }> } };
    expect(next.body.messages[0].content).toContain("- [x] Read a.ts\n- [~] Fix it");
  });

  it("offers glob, grep and read_file on a folder read in memory, never the writes", async () => {
    const folder = await readFolder([file("proj/src/a.ts", "const x = 1; // TODO\n")]);
    const steps: FakeAnswer = (b, round) => round === 0 ? reply(null, call("g", "grep", { pattern: "TODO" }), call("w", "write_file", { path: "b.ts", content: "x" })) : reply(String(b.messages.filter((x) => x.role === "tool").map((x) => x.content).join(" | ")));
    const w = await world(steps);
    const a = await w.chat.ask(ask("todos?", { folder }));
    const first = w.gw.seen[0].inner as { body: { tools: Array<{ function: { name: string } }> } };
    expect(first.body.tools.map((t) => t.function.name)).toEqual(["list_files", "glob", "grep", "read_file", "update_plan"]);
    expect(a.text).toContain("src/a.ts:1: const x = 1; // TODO");
    expect(a.text).toContain("no writable folder is attached");
  });
});
