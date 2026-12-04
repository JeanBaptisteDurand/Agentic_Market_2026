/**
 * Who is asking, for the limits (spec S4 § 3, I12): the client's address, as the socket gives it,
 * or, **only when configured** behind our reverse proxy, the last `X-Forwarded-For` entry (the
 * one our proxy wrote). A client cannot pick its own address by sending that header to a
 * faucet that does not trust a proxy.
 *
 * IPv6 clients are counted by their /64 network: one machine usually holds a whole /64 and could
 * otherwise ask again from each address of it.
 */
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";

export type ClientAddress = (c: Context) => string;

export const socketAddress: ClientAddress = (c) => {
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    return "unknown";
  }
};

export const forwardedAddress: ClientAddress = (c) => {
  const last = c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim();
  return last ? last : socketAddress(c);
};

function expandIpv6(address: string): string[] | null {
  const [head = "", tail, extra] = address.split("::");
  if (extra !== undefined) return null;
  const left = head === "" ? [] : head.split(":");
  const right = tail === undefined || tail === "" ? [] : tail.split(":");
  if (tail === undefined && left.length !== 8) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 0) return null;
  const groups = [...left, ...Array<string>(tail === undefined ? 0 : missing).fill("0"), ...right];
  return groups.length === 8 && groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g)) ? groups : null;
}

/**
 * The network a client sits in, for the second limit (red team F1, docs/security-review.md): an
 * IPv4 /24 or an IPv6 /48. A free IPv6 tunnel broker hands anyone a routed /48, i.e. 65 536 /64s,
 * each a new "client" for the first limit: the whole day's credit from one laptop.
 */
export function networkKeyOf(address: string): string {
  const plain = address.replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(plain);
  const v4 = mapped ? mapped[1]! : /^\d+\.\d+\.\d+\.\d+$/.test(plain) ? plain : null;
  if (v4 !== null) return `${v4.split(".").slice(0, 3).join(".")}.0/24`;
  const groups = expandIpv6(plain);
  if (groups === null) return plain.toLowerCase();
  return `${groups.slice(0, 3).map((g) => g.toLowerCase().replace(/^0+(?=.)/, "")).join(":")}::/48`;
}

/** The key the limits use: an IPv4 address as is, an IPv6 address cut to its /64. */
export function limitKeyOf(address: string): string {
  const plain = address.replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(plain);
  if (mapped) return mapped[1] as string;
  if (!plain.includes(":")) return plain;
  const groups = expandIpv6(plain);
  if (groups === null) return plain.toLowerCase();
  return `${groups.slice(0, 4).map((g) => g.toLowerCase().replace(/^0+(?=.)/, "")).join(":")}::/64`;
}
