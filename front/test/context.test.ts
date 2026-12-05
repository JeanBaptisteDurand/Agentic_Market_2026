// Ce que reçoit le modèle : le message système (l'ordre des explications, les règles, le vrai catalogue, le dossier),
// l'historique borné, le corps OpenAI, et le hachage du corps (le même texte que celui que la passerelle hache).
import { describe, expect, it } from "vitest";
import { hashBody } from "@am/sdk";
import { HISTORY_MESSAGES, MAX_TOKENS, bodySha256, catalogText, chatBody, historyMessages, sha256Hex, systemPrompt, type Catalog } from "@/ai/context";
import { readFolder } from "@/ai/folder";
import { TOOLS } from "@/ai/tools";
import { toAgents, toServices } from "@/data/live";
import { parseFleet, parseLedger, parseMachines, parseSkills } from "@/data/indexer";
import { NOW, fleet, ledger, machines, skills } from "./fixtures";

const m = parseMachines(machines);
const catalog: Catalog = { services: toServices(parseSkills(skills), m, parseLedger(ledger)), agents: toAgents(m, parseLedger(ledger), parseFleet(fleet), NOW), ok: true };
const file = (path: string, text: string) => { const b = new Blob([text]); return { name: path, size: b.size, webkitRelativePath: path, slice: (a?: number, z?: number) => b.slice(a, z) }; };

describe("the system message", () => {
  it("explains the private AI first, then the sealed skills, then the online agents", () => {
    const t = systemPrompt({ model: "deepseek/deepseek-v4.1-flash-1017", catalog, folder: null, tools: true });
    const ai = t.indexOf("first the private AI"), skills = t.indexOf("then the sealed skills"), agents = t.indexOf("then the online agents");
    expect(ai).toBeGreaterThan(0);
    expect(skills).toBeGreaterThan(ai);
    expect(agents).toBeGreaterThan(skills);
    const c = catalogText(catalog);
    expect(c.indexOf("1. The private AI")).toBeLessThan(c.indexOf("2. The sealed skills"));
    expect(c.indexOf("2. The sealed skills")).toBeLessThan(c.indexOf("3. The online agents"));
  });

  it("names Sealy, the model, the TDX gateway admitted on Hedera, and the rules", () => {
    const t = systemPrompt({ model: "deepseek/deepseek-v4.1-flash-1017", catalog, folder: null, tools: false });
    expect(t).toContain("You are Sealy, the console of the Sealy market");
    expect(t).toContain("DeepSeek V4.1 Flash");
    expect(t).toContain("Intel TDX machine admitted on Hedera");
    expect(t).toContain("Never recommend a trade, a token, an asset or an investment");
    expect(t).toContain("When you do not know, say so");
    expect(t).toContain("plain text");
    expect(t).not.toContain("You can use the tools");
    expect(t).toContain("add one with the Folder button");
  });

  it("carries the real catalogue the page read: names, prices and admission", () => {
    const t = systemPrompt({ model: "x", catalog, folder: null, tools: true });
    expect(t).toContain("video-cut (id video-cut)");
    expect(t).toContain("Private AI (id private-ai)");
    expect(t).toContain("from 0.015 USDC a call");
    expect(t).toContain("trapped-demo");
    expect(t).toContain("dca-5");
  });

  it("adds the folder's files under their paths when there is one", async () => {
    const folder = await readFolder([file("proj/src/a.ts", "export const answer = 42;")]);
    const t = systemPrompt({ model: "x", catalog, folder, tools: true });
    expect(t).toContain("The visitor attached a working folder");
    expect(t).toContain("=== proj/src/a.ts (25 B) ===\nexport const answer = 42;");
  });

  it("says so when the catalogue could not be read", () => {
    expect(catalogText({ services: [], agents: [], ok: false })).toContain("could not read the catalogue");
  });
});

describe("the conversation sent", () => {
  it("keeps the last questions and answers, starting on a question, within bounds", () => {
    const turns = Array.from({ length: 30 }, (_, i) => ({ who: (i % 2 ? "sealy" : "you") as "you" | "sealy", text: `t${i}` }));
    const h = historyMessages(turns);
    expect(h.length).toBeLessThanOrEqual(HISTORY_MESSAGES);
    expect(h[0].role).toBe("user");
    expect(h[h.length - 1]).toEqual({ role: "assistant", content: "t29" });
    expect(historyMessages([{ who: "sealy", text: "hello" }])).toEqual([]);
    expect(historyMessages([{ who: "you", text: "x".repeat(30_000) }])).toEqual([]);
  });

  it("is the OpenAI body: model, system, history, question, 6000 tokens, the tools", () => {
    const b = chatBody({ model: "deepseek/deepseek-v4.1-flash-1017", catalog, folder: null, history: [{ who: "you", text: "hi" }, { who: "sealy", text: "hello" }], question: "What is video-cut?", tools: true });
    expect(b.model).toBe("deepseek/deepseek-v4.1-flash-1017");
    expect(b.max_tokens).toBe(MAX_TOKENS);
    expect(MAX_TOKENS).toBe(6000);
    expect(b.messages.map((x) => x.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(b.messages[3]).toEqual({ role: "user", content: "What is video-cut?" });
    expect(b.tools).toEqual(TOOLS);
    expect(b.tool_choice).toBe("auto");
    expect(chatBody({ model: "x", catalog, folder: null, history: [], question: "q", tools: false }).tools).toBeUndefined();
  });
});

describe("the body hash", () => {
  it("is SHA-256 of the UTF-8 text, 0x and 64 lowercase hex digits (fixed vector)", async () => {
    expect(await sha256Hex("abc")).toBe("0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(await sha256Hex("é")).toBe(hashBody("é"));
  });

  it("is the string the gateway hashes for the credit proof, after the inner request's JSON round trip", async () => {
    const body = chatBody({ model: "deepseek/deepseek-v4.1-flash-1017", catalog, folder: null, history: [], question: "Ünïcode   \"quotes\" and a lone \ud800 surrogate", tools: true });
    const ours = await bodySha256(body);
    expect(ours).toBe(hashBody(JSON.stringify(body)));
    // what the gateway does: parse the opened inner request, then hash JSON.stringify of its body
    const inner = JSON.parse(JSON.stringify({ v: 1, method: "POST", path: "/v1/chat/completions", headers: {}, body })) as { body: unknown };
    // the gateway's own function (imported at test time: the front's type check does not read the enclave's sources)
    const gatewayCredits = new URL("../../enclave/gateway/src/credits.ts", import.meta.url).href;
    const { creditProofMessage } = (await import(/* @vite-ignore */ gatewayCredits)) as { creditProofMessage: (packId: string, body: unknown) => string };
    expect(creditProofMessage("0123456789abcdef0123456789abcdef", inner.body)).toBe(`sealcell credit v1\n0123456789abcdef0123456789abcdef\n${ours}`);
  }, 60_000);
});
