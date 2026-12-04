/**
 * The model provider of the rehearsal: a stand-in for RedPill, on 127.0.0.1 only. It serves what the
 * gateway reaches upstream (OpenAI `/v1/chat/completions` and Anthropic `/v1/messages`, each answer
 * with an `x-receipt-id`), and an ACI-like attestation that `aciStandIn.ts` verifies for the gateway:
 *
 *   GET /v1/aci/attestation?nonce=<64 hex>  ->  { v, provider, nonce, composeHash, notAfter, lines, report, signature }
 *   GET /v1/aci/receipts/<id>               ->  { id, signature }
 *
 * Both are signed by a key born in this process (never written anywhere): the verifier pins its
 * address, as the real one pins RedPill's accepted compose hashes. `mode` turns the attestation bad
 * on purpose (the hardware check fails, or the keyset is expired) to show the gateway's 503 (I2).
 *
 * The answers are made from the request's own text, so the product code reads them as a model's:
 * - the fleet host's decision prompt (`buildAiMessages`): `{"buy": true, "amount": "<its bound>", …}`;
 * - video-cut's plan prompt (`buildPlanPrompt`): segments over the listed clips, adding up to the target;
 * - the data seller's summary prompt (`summaryRequest`): one sentence with the facts' own numbers;
 * - anything else: a short sentence.
 * No content is logged; the server keeps only counts and sizes.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { keccak256, toBytes } from "viem";

export type MockProviderMode = "good" | "bad-quote" | "expired";

export type MockProvider = {
  url: string;
  /** The OpenAI-compatible base the gateway is configured with (`<url>/v1`). */
  baseURL: string;
  /** The address of the key that signs the attestation and the receipts (the verifier pins it). */
  signer: `0x${string}`;
  /** The API key the gateway sends (a fixed rehearsal value: no real provider exists here). */
  apiKey: string;
  mode: MockProviderMode;
  /** Completions served (both routes), with the size of each request body. */
  completions: Array<{ path: string; bytes: number; model: string | null; kind: string }>;
  attestations: number;
  close(): Promise<void>;
};

export const MOCK_API_KEY = "rehearsal-mock-provider-key";

const REQUIRED = ["id-1", "id-2", "id-3", "id-4"] as const;

/** The canonical text a mock attestation is signed over (every field but `signature`, sorted keys). */
export function attestationText(fields: Record<string, unknown>): string {
  const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : v !== null && typeof v === "object" ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])])) : v);
  return JSON.stringify(sorted(fields));
}

async function readBody(req: IncomingMessage, max: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)), ...headers });
  res.end(text);
}

/** The text of the system and user messages of an OpenAI or Anthropic body. */
function promptOf(body: Record<string, unknown>): { system: string; user: string } {
  const text = (content: unknown): string =>
    typeof content === "string" ? content : Array.isArray(content) ? content.map((c) => (typeof c === "object" && c !== null && typeof (c as { text?: unknown }).text === "string" ? (c as { text: string }).text : "")).join("\n") : "";
  let system = typeof body["system"] === "string" ? (body["system"] as string) : "";
  let user = "";
  for (const m of Array.isArray(body["messages"]) ? (body["messages"] as Array<{ role?: unknown; content?: unknown }>) : []) {
    if (m.role === "system") system += text(m.content);
    else if (m.role === "user") user = text(m.content);
  }
  return { system, user };
}

/** The fleet host's decision: buy at the bound the prompt names. */
export function decisionAnswer(system: string): string {
  const m = /between ([0-9.]+) and ([0-9.]+)/.exec(system);
  const max = m?.[2] ?? "0.00";
  return JSON.stringify({ buy: true, amount: max, reason: "Price below its 7-day average and the two oracles agree." });
}

/** video-cut's plan: one segment per clip in order, equal shares of the target, within each clip. */
export function planAnswer(user: string): string {
  const target = Number(/TARGET_SECONDS: (\d+)/.exec(user)?.[1] ?? "10");
  const lines = user.split("\n");
  const at = lines.indexOf("CLIPS:");
  const clips = (at >= 0 ? JSON.parse(lines[at + 1] ?? "[]") : []) as Array<{ name: string; durationSeconds: number }>;
  const segments: Array<{ clip: string; from: number; to: number; caption?: string }> = [];
  let left = target;
  for (let i = 0; left > 0.01 && clips.length > 0 && i < 20; i++) {
    const clip = clips[i % clips.length]!;
    const share = Math.min(clip.durationSeconds, Math.max(0.5, i < clips.length - 1 ? target / clips.length : left));
    const take = Math.round(Math.min(share, left) * 1000) / 1000;
    if (take < 0.5) break;
    segments.push({ clip: clip.name, from: 0, to: take, ...(i === 0 ? { caption: "Local rehearsal" } : {}) });
    left = Math.round((left - take) * 1000) / 1000;
  }
  return JSON.stringify({ segments });
}

/** The data seller's summary: the facts' own numbers, in a factual sentence. */
export function summaryAnswer(user: string): string {
  const f = JSON.parse(user) as {
    chainlinkHbarUsd?: { status?: string; usd?: string | null };
    supraHbarUsd?: { status?: string; usd?: string | null };
    saucerswapV2HbarPerTestUsdc?: string | null;
    saucerswapV1HbarPerTestUsdc?: string | null;
  };
  const oracle = (name: string, o: { status?: string; usd?: string | null } | undefined) => (o?.usd && o.status === "ok" ? `${name} ${o.usd}` : `${name} missing`);
  const v2 = f.saucerswapV2HbarPerTestUsdc ? `SaucerSwap V2 quotes ${f.saucerswapV2HbarPerTestUsdc} HBAR per test USDC` : "the SaucerSwap V2 quote is missing";
  return `Testnet HBAR/USD reads ${oracle("Chainlink", f.chainlinkHbarUsd)} and ${oracle("Supra", f.supraHbarUsd)}; ${v2}.`;
}

export function answerFor(body: Record<string, unknown>): { text: string; kind: string } {
  const { system, user } = promptOf(body);
  try {
    if (system.startsWith("You time and size one purchase")) return { text: decisionAnswer(system), kind: "fleet-decision" };
    if (system.startsWith("You are the editor of video-cut")) return { text: planAnswer(user), kind: "video-cut-plan" };
    if (system.startsWith("You describe Hedera testnet measurements")) return { text: summaryAnswer(user), kind: "data-seller-summary" };
  } catch {
    // a prompt this stand-in cannot read: the plain answer below
  }
  return { text: "Hello from the local rehearsal's model stand-in.", kind: "chat" };
}

export async function startMockProvider(port: number): Promise<MockProvider> {
  const key = privateKeyToAccount(generatePrivateKey());
  let receiptSeq = 0;
  const self: Omit<MockProvider, "url" | "baseURL" | "close"> = { signer: key.address.toLowerCase() as `0x${string}`, apiKey: MOCK_API_KEY, mode: "good", completions: [], attestations: 0 };

  const server: Server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/v1/aci/attestation") {
        self.attestations++;
        const nonce = url.searchParams.get("nonce") ?? "";
        if (!/^[0-9a-f]{64}$/.test(nonce)) return send(res, 400, { error: "nonce: 64 hex digits" });
        const now = Date.now();
        const lines = REQUIRED.map((id) => ({ id, status: self.mode === "bad-quote" && id === "id-1" ? "fail" : "pass" }));
        const fields = {
          v: 1,
          provider: "redpill (rehearsal stand-in)",
          nonce,
          composeHash: keccak256(toBytes("rehearsal provider compose")).slice(2),
          notAfter: self.mode === "expired" ? now - 1000 : now + 3_600_000,
          lines,
          report: { tcb: "UpToDate (stand-in, no Intel signature)", gpu: "stand-in" },
        };
        const signature = await key.signMessage({ message: attestationText(fields) });
        return send(res, 200, { ...fields, signature });
      }
      const receipt = /^\/v1\/aci\/receipts\/(rcpt-\d+)$/.exec(url.pathname);
      if (req.method === "GET" && receipt) {
        return send(res, 200, { id: receipt[1], signature: await key.signMessage({ message: `receipt ${receipt[1]}` }) });
      }
      if (req.method === "POST" && (url.pathname === "/v1/chat/completions" || url.pathname === "/v1/messages")) {
        if (req.headers.authorization !== `Bearer ${MOCK_API_KEY}`) return send(res, 401, { error: { message: "bad key" } });
        const raw = await readBody(req, 16 * 1024 * 1024);
        if (raw === null) return send(res, 413, { error: { message: "too large" } });
        const body = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
        const { text, kind } = answerFor(body);
        self.completions.push({ path: url.pathname, bytes: raw.length, model: typeof body["model"] === "string" ? body["model"] : null, kind });
        const input = Math.max(1, Math.round(raw.length / 4));
        const output = Math.max(1, Math.round(text.length / 4));
        const id = `rcpt-${++receiptSeq}`;
        const answer =
          url.pathname === "/v1/messages"
            ? { id: `msg_${receiptSeq}`, type: "message", role: "assistant", model: body["model"], content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: input, output_tokens: output } }
            : { id: `chatcmpl-${receiptSeq}`, object: "chat.completion", model: body["model"], choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }], usage: { prompt_tokens: input, completion_tokens: output } };
        return send(res, 200, answer, { "x-receipt-id": id });
      }
      send(res, 404, { error: "not found" });
    })().catch(() => {
      if (!res.headersSent) send(res, 500, { error: "stand-in error" });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return Object.assign(self, {
    url,
    baseURL: `${url}/v1`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }) as MockProvider;
}

