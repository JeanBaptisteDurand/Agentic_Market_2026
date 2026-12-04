/**
 * The call to RedPill, through the pinned and verified channel only (`ProviderSession.fetch`).
 *
 * - `/v1/chat/completions` (OpenAI format) and `/v1/messages` (Anthropic format, for Claude Code:
 *   relayed to the same route of RedPill, with the same receipts and limits, spec S2 § 2).
 * - No streaming through the seal in v1: `stream` is forced to false (the bridge re-emits SSE).
 * - Limits: 8 192 output tokens at most (`max_tokens` and `max_completion_tokens` are capped, and
 *   set when absent), one completion per request (`n`, `best_of` and the log-probability fields
 *   are removed: each would multiply what one call costs); the request is 12 MB at most (the sealed
 *   envelope, `GATEWAY_MACHINE_LIMITS`); 120 s at most (the signal).
 * - RedPill's budget exhausted (`402 insufficient_quota`) becomes a clear 503, never a silent
 *   switch to another provider.
 * - The API key comes from the encrypted environment and only ever goes in the upstream header.
 */
import { readBodyLimited } from "@am/enclave-kit";
import type { GatewayModel } from "./models.ts";
import type { ProviderSession } from "./provider.ts";

export const MAX_OUTPUT_TOKENS = 8_192;
const MAX_UPSTREAM_RESPONSE_BYTES = 8 * 1024 * 1024;

export type UpstreamKind = "openai" | "anthropic";

export type UpstreamResult =
  | { ok: true; body: unknown; usage: { input: number; output: number }; receiptId: string | null }
  | { ok: false; status: number; message: string };

/** Fields that would make one paid call cost several (several completions, or log probabilities per token). */
export const REMOVED_FIELDS = ["n", "best_of", "logprobs", "top_logprobs", "stream_options", "provider"] as const;

/** The body RedPill gets: the client's, with our model id, no stream, capped output, one completion, no client `provider` field. */
export function upstreamBody(kind: UpstreamKind, body: Record<string, unknown>, model: GatewayModel): Record<string, unknown> {
  const out: Record<string, unknown> = { ...body, model: model.id, stream: false };
  for (const field of REMOVED_FIELDS) delete out[field];
  const cap = (value: unknown): number => (typeof value === "number" && Number.isInteger(value) && value > 0 ? Math.min(value, MAX_OUTPUT_TOKENS) : MAX_OUTPUT_TOKENS);
  out["max_tokens"] = cap(body["max_tokens"]);
  if (kind === "openai" && body["max_completion_tokens"] !== undefined) out["max_completion_tokens"] = cap(body["max_completion_tokens"]);
  return out;
}

function usageOf(kind: UpstreamKind, body: unknown): { input: number; output: number } {
  const usage = typeof body === "object" && body !== null ? (body as { usage?: Record<string, unknown> }).usage : undefined;
  const n = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0);
  if (!usage) return { input: 0, output: 0 };
  return kind === "openai" ? { input: n(usage["prompt_tokens"]), output: n(usage["completion_tokens"]) } : { input: n(usage["input_tokens"]), output: n(usage["output_tokens"]) };
}

async function readLimited(response: Response): Promise<string | null> {
  const bytes = await readBodyLimited(response, MAX_UPSTREAM_RESPONSE_BYTES);
  return bytes === null ? null : new TextDecoder().decode(bytes);
}

function providerMessage(body: unknown): string {
  if (typeof body === "object" && body !== null) {
    const error = (body as { error?: unknown }).error;
    if (typeof error === "string") return error.slice(0, 300);
    if (typeof error === "object" && error !== null && typeof (error as { message?: unknown }).message === "string") {
      return ((error as { message: string }).message).slice(0, 300);
    }
  }
  return "the model provider refused the request";
}

export async function callUpstream(input: {
  session: ProviderSession;
  baseURL: string;
  apiKey: string;
  kind: UpstreamKind;
  body: Record<string, unknown>;
  model: GatewayModel;
  /** `anthropic-version` and `anthropic-beta` from the inner request, for `/v1/messages`. */
  forwardHeaders?: Record<string, string>;
  signal: AbortSignal;
}): Promise<UpstreamResult> {
  const path = input.kind === "openai" ? "/chat/completions" : "/messages";
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${input.apiKey}` };
  if (input.kind === "anthropic") {
    // only these two, only printable ASCII (no header injection toward the provider)
    const safe = (v: string | undefined) => (v !== undefined && /^[\x21-\x7e][\x20-\x7e]{0,199}$/.test(v) ? v : undefined);
    headers["anthropic-version"] = safe(input.forwardHeaders?.["anthropic-version"]) ?? "2023-06-01";
    const beta = safe(input.forwardHeaders?.["anthropic-beta"]);
    if (beta !== undefined) headers["anthropic-beta"] = beta;
  }
  let response: Response;
  try {
    response = await input.session.fetch(`${input.baseURL.replace(/\/+$/, "")}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(upstreamBody(input.kind, input.body, input.model)),
      signal: input.signal,
    });
  } catch {
    return { ok: false, status: input.signal.aborted ? 504 : 502, message: input.signal.aborted ? "the model took too long" : "the model provider could not be reached on the verified channel" };
  }
  const text = await readLimited(response);
  if (text === null) return { ok: false, status: 502, message: "the model's answer is too large" };
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { ok: false, status: 502, message: "the model provider answered something that is not JSON" };
  }
  if (response.status === 402) return { ok: false, status: 503, message: "the gateway's model budget is exhausted (insufficient_quota); nothing was charged" };
  if (response.status === 429) return { ok: false, status: 429, message: "the model provider is rate limiting; retry later" };
  if (response.status >= 500) return { ok: false, status: 502, message: providerMessage(body) };
  if (response.status !== 200) return { ok: false, status: response.status, message: providerMessage(body) };
  return { ok: true, body, usage: usageOf(input.kind, body), receiptId: response.headers.get("x-receipt-id") };
}
