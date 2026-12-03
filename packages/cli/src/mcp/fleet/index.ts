/**
 * The fleet tools of the MCP server (spec S6 § 4, spec S7, docs/contracts/fleet-tools.md).
 * Owned by lane C: only this folder. The MCP index (lane D) calls `registerFleetTools`.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

/** What the MCP index gives to the fleet tools. */
export type FleetToolContext = {
  /** The local config folder, e.g. ~/.config/<brand>. */
  configDir: string;
  /** Our indexer, e.g. https://<domain> (GET /api/fleet). */
  apiBaseUrl: string;
  /** The verified fleet host (POST /agents). */
  fleetHostUrl: string;
  /** JSON-RPC relays, in order (Hashio first; never a keyed URL on the user's machine). */
  jsonRpcUrls: string[];
  /** Hedera mirror node REST base URL. */
  mirrorNodeUrl: string;
  /**
   * Invariant I15: opens the MCP confirmation dialog with at least one mandatory field.
   * Resolves true only if the person filled the mandatory field correctly and accepted.
   * Resolves false if declined, cancelled, empty, wrong, or if the host cannot show a dialog.
   */
  confirm(request: ConfirmRequest): Promise<boolean>;
};

export type ConfirmRequest = {
  /** What will be spent, in plain words (amounts, token, recipient, vault). */
  message: string;
  /** The mandatory field: the person types the value (e.g. the total budget) or ticks "I confirm". */
  requiredField:
    | { kind: "type-exact"; name: string; title: string; mustEqual: string }
    | { kind: "checkbox"; name: string; title: string };
};

/** Registers the fleet_* tools. The real tools land with lane C. */
export function registerFleetTools(_server: McpServer, _ctx: FleetToolContext): void {
  // Intentionally empty until the fleet tools are merged.
}
