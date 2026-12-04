/**
 * The bridge's local token (red team goal 1, docs/security-review.md): every route of the bridge
 * (`/v1/*`, `/local/*`, and any other path) answers only a caller that presents the token of the
 * 0600 `bridge-token` file, as `authorization: Bearer <token>` (OpenAI clients, Claude Code's
 * `ANTHROPIC_AUTH_TOKEN`) or `x-api-key: <token>` (Claude Code's `ANTHROPIC_API_KEY`).
 *
 * What it stops: a process that can open a TCP connection to 127.0.0.1 but cannot read the user's
 * files (another account on the machine, a sandboxed app, a container forwarded to the loopback).
 * The comparison is on SHA-256 digests with `timingSafeEqual`, so neither the length nor any prefix
 * of the token leaks through timing; a presented value is never logged nor echoed in an error.
 */
import { createHash, timingSafeEqual } from "node:crypto";

/** The token `wallets.ts` writes: 32 random bytes in lowercase hex. */
export const LOCAL_TOKEN_PATTERN = /^[0-9a-f]{64}$/;

const BEARER = /^bearer[ \t]+(\S+)[ \t]*$/i;

const digest = (text: string): Buffer => createHash("sha256").update(text, "utf8").digest();

/** The values a request presents as the local token (both headers are read; empty ones are ignored). */
export function presentedTokens(headers: { authorization?: string | undefined; "x-api-key"?: string | undefined }): string[] {
  const out: string[] = [];
  const bearer = BEARER.exec(headers.authorization ?? "")?.[1];
  if (bearer !== undefined && bearer !== "") out.push(bearer);
  const apiKey = (headers["x-api-key"] ?? "").trim();
  if (apiKey !== "") out.push(apiKey);
  return out;
}

/** A checker bound to the token read at start: true when one presented value is the token (constant time). */
export function tokenChecker(token: string): (presented: readonly string[]) => boolean {
  if (!LOCAL_TOKEN_PATTERN.test(token)) throw new Error("the bridge's local token is not 32 bytes of lowercase hex");
  const expected = digest(token);
  return (presented) => {
    let ok = false;
    // every value is compared (no early exit): the time does not say which header matched
    for (const value of presented) ok = timingSafeEqual(expected, digest(value)) || ok;
    return ok;
  };
}

/** The header a local client sends (never put the token in a URL, a log line or an error). */
export const bridgeAuthHeaders = (token: string): { authorization: string } => ({ authorization: `Bearer ${token}` });
