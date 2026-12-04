/**
 * Words written by someone else that our messages quote (red team goal 3): the error body of the
 * fleet host, the error of a JSON-RPC relay or of the store, the fields of a machine's 402. These
 * messages reach the person's coding assistant (MCP tool errors, the bridge's API errors), which may
 * read an order in them. So a quoted text passes the reason filter (`detectUnsafeText`) or is
 * withheld, and a quoted value must have the shape of an id; our own words are never filtered.
 */
import { detectUnsafeText } from "@am/sdk";

/** What replaces quoted words that fail the filter. */
export const WITHHELD_UPSTREAM = "[its words were withheld: they contained a link, code or instruction-like words]";

/** A text from the network, on one line, 200 characters at most, shown only when it passes the filter. */
export function networkText(text: string, max = 200): string {
  const line = text.replace(/\s+/g, " ").trim().slice(0, max);
  // A status line ("answered HTTP 503") is not an order: it is read without its "HTTP".
  return line !== "" && detectUnsafeText(line.replace(/\bHTTP (?=\d{3}\b)/g, "")).length === 0 ? line : WITHHELD_UPSTREAM;
}

/**
 * A single value from the network (an asset, a network, a scheme, a payTo), quoted only when it looks
 * like one: a Hedera id, an EVM address, or a short `word` or `word:word` (`exact`, `hedera:testnet`).
 */
export function networkValue(value: unknown): string {
  const text = typeof value === "string" ? value : String(value);
  return /^(?:\d{1,10}\.\d{1,10}\.\d{1,12}|0x[0-9a-fA-F]{40}|[a-z0-9]{1,16}(?::[a-z0-9-]{1,32})?)$/.test(text) ? text : "(a value not shown)";
}
