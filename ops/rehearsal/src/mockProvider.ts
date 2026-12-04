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
 * - a request naming `[rehearsal:read <absolute path>]` that offers a file-reading tool (`Read` in the
 *   Anthropic form, `read` in the OpenAI form): first a call of that tool on that path, then, once the
 *   tool's result is in the conversation, a sentence quoting the `REHEARSAL-…` marker it found there
 *   (the real clients' tool round trip, `clients.ts`);
 * - anything else: a short sentence.
 * No content is logged; the server keeps only counts and sizes.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { keccak256, toBytes } from "viem";

export type MockProviderMode = "good" | "bad-quote" | "expired";

/**
 * How the stand-in's completions fail (the chaos rehearsal, docs/chaos.md § 5); its attestation stays good:
 * - `5xx`: every completion answers 500 at once (the provider down behind its load balancer);
 * - `slow`: every completion answers right after `ms` (the provider overloaded);
 * - `hang`: every completion is read, then never answered (the connection stays open until the caller gives up).
 */
export type MockProviderFailure = null | { kind: "5xx" } | { kind: "slow"; ms: number } | { kind: "hang" };

export type MockProvider = {
  url: string;
  /** The OpenAI-compatible base the gateway is configured with (`<url>/v1`). */
  baseURL: string;
  /** The address of the key that signs the attestation and the receipts (the verifier pins it). */
  signer: `0x${string}`;
  /** The API key the gateway sends (a fixed rehearsal value: no real provider exists here). */
  apiKey: string;
  mode: MockProviderMode;
  /** Completions fail this way while set (null: they are served). */
  failure: MockProviderFailure;
  /** Completions that reached the stand-in while it was failing (counted, never served). */
  failed: number;
  /** Completions served (both routes), with the size of each request body and its number of messages. */
  completions: Array<{ path: string; bytes: number; model: string | null; kind: string; messages: number; tools: number }>;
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

/** The plain answer, for any prompt this stand-in does not recognise. */
export const PLAIN_ANSWER = "Hello from the local rehearsal's model stand-in.";

/** The marker a real client's prompt carries to ask for the tool round trip. */
const READ_MARKER = /\[rehearsal:read (\/[^\]\s]+)\]/;
/** What the file read by the tool carries, quoted back once the tool's result is in the conversation. */
const FILE_MARKER = /REHEARSAL-[A-Z0-9-]{4,64}/;

/** The names of the tools a body offers (Anthropic `name`, OpenAI `function.name`). */
function toolNames(body: Record<string, unknown>): string[] {
  const tools = Array.isArray(body["tools"]) ? (body["tools"] as Array<Record<string, unknown>>) : [];
  return tools.map((t) => (typeof t["name"] === "string" ? t["name"] : typeof (t["function"] as { name?: unknown } | undefined)?.name === "string" ? (t["function"] as { name: string }).name : "")).filter((n) => n !== "");
}

/**
 * The name of the path argument of the client's file-reading tool, read from the schema it sends (OpenCode 1
 * calls it `filePath`, the coding assistant `file_path`; another version may call it `path`).
 */
export function pathArgument(body: Record<string, unknown>, tool: string): string {
  const tools = Array.isArray(body["tools"]) ? (body["tools"] as Array<Record<string, unknown>>) : [];
  const found = tools.find((t) => t["name"] === tool || (t["function"] as { name?: unknown } | undefined)?.name === tool);
  const schema = (found?.["input_schema"] ?? (found?.["function"] as { parameters?: unknown } | undefined)?.parameters ?? {}) as { properties?: Record<string, unknown>; required?: unknown };
  const properties = Object.keys(schema.properties ?? {});
  const known = ["filePath", "file_path", "path"].find((k) => properties.includes(k));
  if (known !== undefined) return known;
  const required = Array.isArray(schema.required) ? schema.required.filter((r): r is string => typeof r === "string") : [];
  return required[0] ?? (tool === "Read" ? "file_path" : "filePath");
}

/**
 * The tool round trip of a real client (null when the request does not ask for it): a call of the
 * client's file-reading tool, then, when the conversation carries the tool's result, the marker read.
 */
export function toolAnswer(path: string, body: Record<string, unknown>, seq: number): { answer: Record<string, unknown>; kind: string } | null {
  const messages = Array.isArray(body["messages"]) ? (body["messages"] as Array<Record<string, unknown>>) : [];
  const flat = JSON.stringify(messages);
  const file = READ_MARKER.exec(flat)?.[1];
  if (file === undefined) return null;
  const anthropic = path === "/v1/messages";
  const tool = anthropic ? "Read" : "read";
  if (!toolNames(body).includes(tool)) return null;
  const hasResult = anthropic ? flat.includes('"tool_result"') : messages.some((m) => m["role"] === "tool");
  if (hasResult) {
    // the marker of the file, read from the tool results only (the prompt itself never carries it)
    const results = anthropic
      ? messages.flatMap((m) => (Array.isArray(m["content"]) ? (m["content"] as Array<Record<string, unknown>>) : [])).filter((c) => c["type"] === "tool_result")
      : messages.filter((m) => m["role"] === "tool");
    const found = FILE_MARKER.exec(JSON.stringify(results))?.[0] ?? "no marker";
    const text = `The note says ${found}.`;
    return { kind: "tool-result", answer: anthropic ? anthropicText(seq, body, text) : openAiText(seq, body, text) };
  }
  if (anthropic) {
    return {
      kind: "tool-call",
      answer: { id: `msg_${seq}`, type: "message", role: "assistant", model: body["model"], content: [{ type: "text", text: "Reading the note." }, { type: "tool_use", id: `toolu_rehearsal_${seq}`, name: tool, input: { [pathArgument(body, tool)]: file } }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } },
    };
  }
  return {
    kind: "tool-call",
    answer: { id: `chatcmpl-${seq}`, object: "chat.completion", model: body["model"], choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [{ id: `call_rehearsal_${seq}`, type: "function", function: { name: tool, arguments: JSON.stringify({ [pathArgument(body, tool)]: file }) } }] }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 10 } },
  };
}

function anthropicText(seq: number, body: Record<string, unknown>, text: string): Record<string, unknown> {
  return { id: `msg_${seq}`, type: "message", role: "assistant", model: body["model"], content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: Math.max(1, Math.round(text.length / 4)) } };
}

function openAiText(seq: number, body: Record<string, unknown>, text: string): Record<string, unknown> {
  return { id: `chatcmpl-${seq}`, object: "chat.completion", model: body["model"], choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: Math.max(1, Math.round(text.length / 4)) } };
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
  return { text: PLAIN_ANSWER, kind: "chat" };
}

export async function startMockProvider(port: number): Promise<MockProvider> {
  const key = privateKeyToAccount(generatePrivateKey());
  let receiptSeq = 0;
  const self: Omit<MockProvider, "url" | "baseURL" | "close"> = { signer: key.address.toLowerCase() as `0x${string}`, apiKey: MOCK_API_KEY, mode: "good", failure: null, failed: 0, completions: [], attestations: 0 };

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
        const failure = self.failure;
        if (failure !== null && failure.kind === "5xx") {
          self.failed++;
          return send(res, 500, { error: { message: "upstream unavailable (stand-in failing)", type: "server_error" } });
        }
        if (failure !== null && failure.kind === "hang") {
          self.failed++;
          return; // read, never answered: the caller's own limit ends it
        }
        if (failure !== null && failure.kind === "slow") await new Promise((r) => setTimeout(r, failure.ms));
        const body = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
        const messages = Array.isArray(body["messages"]) ? body["messages"].length : 0;
        const tools = toolNames(body).length;
        const id = `rcpt-${++receiptSeq}`;
        const viaTool = toolAnswer(url.pathname, body, receiptSeq);
        if (viaTool !== null) {
          self.completions.push({ path: url.pathname, bytes: raw.length, model: typeof body["model"] === "string" ? body["model"] : null, kind: viaTool.kind, messages, tools });
          return send(res, 200, viaTool.answer, { "x-receipt-id": id });
        }
        const { text, kind } = answerFor(body);
        self.completions.push({ path: url.pathname, bytes: raw.length, model: typeof body["model"] === "string" ? body["model"] : null, kind, messages, tools });
        const input = Math.max(1, Math.round(raw.length / 4));
        const output = Math.max(1, Math.round(text.length / 4));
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
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections(); // a hung completion (failure "hang") never ends by itself
      }),
  }) as MockProvider;
}

