/**
 * The contract between the MCP index (lane D) and the fleet tools (lane C): what the index gives
 * (`FleetToolContext`) and the confirmation dialog of invariant I15.
 */
import type { Deployments } from "@am/sdk";

/** What the MCP index gives to the fleet tools. */
export type FleetToolContext = {
  /** The local config folder, e.g. ~/.config/<brand>. */
  configDir: string;
  /** Our indexer, e.g. https://<domain> (GET /api/fleet). */
  apiBaseUrl: string;
  /** The verified fleet host (its `/attestation` and `/sealed/v1`). */
  fleetHostUrl: string;
  /** JSON-RPC relays, in order (Hashio first; never a keyed URL on the user's machine). */
  jsonRpcUrls: string[];
  /** Hedera mirror node REST base URL. */
  mirrorNodeUrl: string;
  /**
   * Invariant I15: opens the MCP confirmation dialog with at least one mandatory field.
   * Resolves true only if the person filled the mandatory field correctly and accepted.
   * Resolves false if declined, cancelled, empty, wrong, or if the host cannot show a dialog.
   * It may resolve a `ConfirmOutcome` instead, to say why (the tools then give the exact error code).
   */
  confirm(request: ConfirmRequest): Promise<ConfirmAnswer>;
  /**
   * `deployments/hedera-testnet.json` (our contracts: `EnclaveRegistry`, `AgentVaultFactory`).
   * Without it, the tools that write on chain answer `not-supported`.
   */
  deployments?: Deployments | null;
};

export type ConfirmRequest = {
  /** What will be spent, in plain words (amounts, token, recipient, vault). */
  message: string;
  /** The mandatory field: the person types the value (e.g. the total budget) or ticks "I confirm". */
  requiredField:
    | { kind: "type-exact"; name: string; title: string; mustEqual: string }
    | { kind: "checkbox"; name: string; title: string };
};

/** Why a dialog did not confirm: declined or cancelled, a wrong or empty field, or no dialog in this host. */
export type ConfirmOutcome = { confirmed: true } | { confirmed: false; reason: "declined" | "invalid" | "unsupported" };

export type ConfirmAnswer = boolean | ConfirmOutcome;
