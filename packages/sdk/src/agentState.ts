/**
 * Computing an agent's state from public data (spec S7 § 5), so that the indexer
 * (`/api/fleet`) and the panel's direct mirror-node fallback show the same thing.
 *
 * Precedence: stopped > starting > paused > offline > error > running. Alerts are listed
 * whatever the state (a paused agent can still be low on HBAR).
 */
import { LOW_HBAR_TINYBARS } from "./constants.ts";
import type { AgentGroup, AgentRowState, AlertCode } from "./contracts/agentState.ts";

export type AgentStateInput = {
  /** Now, unix seconds. */
  now: number;
  /** The step (1 to 7) while `fleet_launch` runs, from `fleet_list`; null or absent otherwise. */
  launchStep?: number | null;
  /** The vault's state (`eth_call`); null for an agent without a vault (the Sentinel). */
  vault: { paused: boolean; killed: boolean; endsAt: number | null } | null;
  /** Unix seconds of the newest `journal-<agent>` message; null if there is none. */
  lastJournalAt: number | null;
  /** The agent's period between turns, seconds (3600 by default; shorter in an accelerated demo). */
  turnSeconds: number;
  lastTurnFailed?: boolean;
  hbarBalanceTinybars?: bigint | null;
  /** Circle USDC base units spent today on AI decisions, and the daily `topUp` cap. */
  aiSpentToday?: bigint | null;
  aiDailyCap?: bigint | null;
  /** When the host's admission ends, unix seconds. */
  hostExpiresAt?: number | null;
  /** The vault was paused by its guardian (the Sentinel), not by the owner. */
  pausedByGuardian?: boolean;
  /** A refusal that no test asked for (a `fleet_test_vault` refusal is expected). */
  unexpectedRefusal?: boolean;
};

export type DerivedAgentState = { state: AgentRowState; alerts: AlertCode[] };

/** An agent is offline after this many turns without a journal entry. */
export const OFFLINE_AFTER_TURNS = 2;
/** The host's admission is flagged when it ends within this many seconds. */
export const HOST_EXPIRY_WARNING_SECONDS = 24 * 3600;

export function deriveAgentState(input: AgentStateInput): DerivedAgentState {
  const alerts: AlertCode[] = [];
  const lowHbar = input.hbarBalanceTinybars != null && input.hbarBalanceTinybars < LOW_HBAR_TINYBARS;
  const aiSpent =
    input.aiSpentToday != null && input.aiDailyCap != null && input.aiDailyCap > 0n && input.aiSpentToday >= input.aiDailyCap;
  const hostExpiring = input.hostExpiresAt != null && input.hostExpiresAt - input.now < HOST_EXPIRY_WARNING_SECONDS;
  const turnFailed = input.lastTurnFailed === true;
  if (lowHbar) alerts.push("low-hbar");
  if (aiSpent) alerts.push("ai-budget-exhausted");
  if (hostExpiring) alerts.push("host-expiring");
  if (turnFailed) alerts.push("turn-failed");
  if (input.pausedByGuardian) alerts.push("paused-by-guardian");
  if (input.unexpectedRefusal) alerts.push("unexpected-refusal");

  const vault = input.vault;
  if (vault && (vault.killed || (vault.endsAt !== null && input.now >= vault.endsAt))) return { state: "stopped", alerts };
  if (input.launchStep != null && input.launchStep >= 1 && input.launchStep <= 7) return { state: "starting", alerts };
  if (vault?.paused) return { state: "paused", alerts };

  const silentFor = input.lastJournalAt === null ? Number.POSITIVE_INFINITY : input.now - input.lastJournalAt;
  if (silentFor > OFFLINE_AFTER_TURNS * input.turnSeconds) {
    alerts.push("no-news");
    return { state: "offline", alerts };
  }
  if (turnFailed || lowHbar || aiSpent || hostExpiring) return { state: "error", alerts };
  return { state: "running", alerts };
}

/** The list group of an agent: Error, Offline and unexpected refusals go to "To check". */
export function agentGroup(state: AgentRowState, alerts: readonly AlertCode[] = []): AgentGroup {
  if (state === "error" || state === "offline" || alerts.includes("unexpected-refusal")) return "to-check";
  if (state === "paused") return "paused";
  if (state === "stopped") return "stopped";
  return "running";
}

/** The default English text of each alert (the indexer may say more, never less). */
export const ALERT_MESSAGES: Record<AlertCode, string> = {
  "low-hbar": "Less than 5 HBAR left for fees",
  "ai-budget-exhausted": "Today's AI budget is spent",
  "host-expiring": "The host's admission ends within 24 h",
  "no-news": "No journal entry for 2 turns",
  "turn-failed": "The last turn failed",
  "unexpected-refusal": "A spend was refused unexpectedly",
  "paused-by-guardian": "Paused by the Sentinel",
};
