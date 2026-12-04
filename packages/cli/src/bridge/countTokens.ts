/**
 * `POST /v1/messages/count_tokens`, answered by the bridge itself: the coding assistant asks it
 * to size its context, and the gateway does not serve it. **An estimate, computed locally: the
 * request is never sent to any machine** (no gateway, no provider, nothing paid, no receipt).
 *
 * The rule (on the high side on purpose: a client that thinks its context is fuller than it is
 * compacts earlier, never later):
 * - every text the model would read (`system`, `messages`, `tools`, `tool_choice`, `thinking`),
 *   as the UTF-8 bytes of its JSON, divided by 3 and rounded up. Code and English run at about
 *   3.5 to 4 bytes per token with the usual tokenizers, so this over-counts them by 15 to 35 %;
 *   text in scripts of 3 bytes per character (Chinese, Japanese) comes out at about one token per
 *   character;
 * - an image counts 1,600 tokens (the most an image of ≈ 1.15 megapixels costs, as Anthropic
 *   documents it: width × height / 750), whatever its bytes; another base64 file (a PDF) counts
 *   its decoded bytes divided by 3.
 */

/** Tokens per image, whatever its size. */
export const IMAGE_TOKENS = 1_600;
/** Bytes per token of the estimate. */
export const BYTES_PER_TOKEN = 3;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

/** A content block whose base64 data is replaced (images by a fixed count, other files by their decoded size). */
function strip(value: unknown, extra: { tokens: number }): unknown {
  if (Array.isArray(value)) return value.map((v) => strip(v, extra));
  if (!isObject(value)) return value;
  const source = value.source;
  if (isObject(source) && source.type === "base64" && typeof source.data === "string") {
    if (value.type === "image") extra.tokens += IMAGE_TOKENS;
    else extra.tokens += Math.ceil((source.data.length * 3) / 4 / BYTES_PER_TOKEN);
    const { data: _data, ...rest } = source;
    return { ...value, source: rest };
  }
  const out: Json = {};
  for (const [k, v] of Object.entries(value)) out[k] = strip(v, extra);
  return out;
}

/** The estimate of `input_tokens` for an Anthropic `count_tokens` body. */
export function estimateInputTokens(body: Json): number {
  const extra = { tokens: 0 };
  const read: Json = {};
  for (const key of ["system", "messages", "tools", "tool_choice", "thinking"] as const) {
    if (body[key] !== undefined) read[key] = strip(body[key], extra);
  }
  const bytes = Buffer.byteLength(JSON.stringify(read), "utf8");
  return Math.max(1, Math.ceil(bytes / BYTES_PER_TOKEN) + extra.tokens);
}
