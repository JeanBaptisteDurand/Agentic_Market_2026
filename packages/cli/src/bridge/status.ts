/**
 * The bridge's read-only status JSON (`GET /local/status`, sdk `BridgeStatusSchema`), read by
 * the panel's band every 15 s (spec S7 § 8): the leak counter and the init wallet's spending.
 * No key, no request content. Also the one-line summary printed by `up` and `leaks`.
 */
import { BridgeStatusSchema, formatUsdc, utcDay, type BridgeStatus, type SpendCaps } from "@am/sdk";
import { formatBytes, type LeakTotals } from "../ledger.ts";
import type { GatewayStatus } from "./gateway.ts";

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

export function buildStatus(input: { leaks: LeakTotals; spentToday: bigint; caps: SpendCaps; gateway: GatewayStatus; now: number }): BridgeStatus {
  const machines = new Set(Object.keys(input.leaks.byMachine));
  if (input.gateway.state === "verified" && input.gateway.machine) machines.add(input.gateway.machine.address);
  const g = input.gateway;
  return BridgeStatusSchema.parse({
    version: 1,
    updatedAt: iso(input.now),
    leaks: {
      sentInClearToUnverifiedBytes: input.leaks.sentInClearToUnverifiedBytes,
      sentEncryptedToVerifiedBytes: input.leaks.sentEncryptedToVerifiedBytes,
      requests: input.leaks.requests,
    },
    spend: {
      day: utcDay(input.now),
      spentToday: formatUsdc(input.spentToday, { minFractionDigits: 2 }),
      dailyCap: formatUsdc(input.caps.daily),
      perCallCap: formatUsdc(input.caps.perCall, { minFractionDigits: 2 }),
    },
    machines: {
      verified: machines.size,
      gateway: {
        account: g.machine?.account ?? null,
        admitted: g.state === "verified",
        expiresAt: g.machine ? iso(g.machine.expiresAt * 1000) : null,
      },
    },
  });
}

/** "Sent in clear to unverified machines: 0 B · encrypted to verified machines: 1.8 MB · 0.15/1 USDC today · 2 machines verified". */
export function statusLine(status: BridgeStatus): string {
  return [
    `Sent in clear to unverified machines: ${formatBytes(status.leaks.sentInClearToUnverifiedBytes)}`,
    `encrypted to verified machines: ${formatBytes(status.leaks.sentEncryptedToVerifiedBytes)}`,
    `${status.spend.spentToday}/${status.spend.dailyCap} USDC today`,
    `${status.machines.verified} machine${status.machines.verified === 1 ? "" : "s"} verified`,
  ].join(" · ");
}
