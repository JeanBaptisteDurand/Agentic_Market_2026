/**
 * The confirmation dialog of the MCP server (invariant I15; spec S3 § 3, spec S7 § 10.2;
 * docs/contracts/fleet-tools.md): an MCP form elicitation with **at least one mandatory
 * field**, typing a value or ticking "I confirm" (unticked by default).
 *
 * Resolves to "confirmed" only when the person accepted and the mandatory field holds the
 * right value. Declined, cancelled, empty, missing or wrong → not confirmed. A host that
 * cannot show a form (no elicitation capability) → "unsupported", and nothing is spent.
 * A host that accepts a form without showing it sends no field (OpenCode 2, bug 63463):
 * that is "invalid" here, because the field is mandatory.
 *
 * What we say: "A human confirms in a dialog, and the vault and the network cap the spend
 * anyway." (A user's `Elicitation` hook can answer for them.)
 */
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { ConfirmRequest } from "./fleet/index.ts";

export type ConfirmOutcome = "confirmed" | "declined" | "cancelled" | "invalid" | "unsupported" | "error";

/** How long the dialog may stay open: a person, not a program, answers it. */
export const CONFIRM_TIMEOUT_MS = 10 * 60_000;

const normalize = (text: string) => text.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

const FIELD_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/;

/** A request we can show: a field name the form accepts, a title, a non-empty value to type. */
function checkRequest(request: ConfirmRequest): string | null {
  if (typeof request.message !== "string" || request.message.trim() === "") return "empty message";
  const field = request.requiredField;
  if (!field || !FIELD_NAME_RE.test(field.name)) return "bad field name";
  if (typeof field.title !== "string" || field.title.trim() === "") return "empty field title";
  if (field.kind === "type-exact" && (typeof field.mustEqual !== "string" || normalize(field.mustEqual) === "")) return "empty value to type";
  if (field.kind !== "type-exact" && field.kind !== "checkbox") return "unknown field kind";
  return null;
}

/** The answer form the fleet tools can read to give the exact error code (`confirmation-declined`, `-invalid`, `-unsupported`). */
export type ConfirmAnswerObject = { confirmed: true } | { confirmed: false; reason: "declined" | "invalid" | "unsupported" };

export type Confirmer = {
  /** The `FleetToolContext.confirm` of lane C: true only when confirmed. */
  confirm(request: ConfirmRequest): Promise<boolean>;
  /** The same, with the reason. */
  confirmWithOutcome(request: ConfirmRequest): Promise<ConfirmOutcome>;
  /** The same, in the fleet tools' `ConfirmOutcome` shape (a timeout counts as declined). */
  confirmAnswer(request: ConfirmRequest): Promise<ConfirmAnswerObject>;
};

export function toConfirmAnswer(outcome: ConfirmOutcome): ConfirmAnswerObject {
  switch (outcome) {
    case "confirmed":
      return { confirmed: true };
    case "declined":
    case "cancelled":
    case "error":
      return { confirmed: false, reason: "declined" };
    case "unsupported":
      return { confirmed: false, reason: "unsupported" };
    case "invalid":
      return { confirmed: false, reason: "invalid" };
  }
}

export function createConfirmer(server: Server, options: { timeoutMs?: number } = {}): Confirmer {
  async function confirmWithOutcome(request: ConfirmRequest): Promise<ConfirmOutcome> {
    if (checkRequest(request) !== null) return "invalid";
    const capabilities = server.getClientCapabilities();
    if (!capabilities?.elicitation?.form) return "unsupported";
    const field = request.requiredField;
    const property =
      field.kind === "checkbox"
        ? { type: "boolean" as const, title: field.title, description: "Tick to confirm. Unticked, nothing is signed.", default: false }
        : { type: "string" as const, title: field.title, description: `Type exactly: ${field.mustEqual}`, minLength: 1 };
    let result;
    try {
      result = await server.elicitInput(
        { mode: "form", message: request.message, requestedSchema: { type: "object", properties: { [field.name]: property }, required: [field.name] } },
        { timeout: options.timeoutMs ?? CONFIRM_TIMEOUT_MS },
      );
    } catch (error) {
      if (error instanceof Error && /does not support/i.test(error.message)) return "unsupported";
      return "error";
    }
    if (result.action === "decline") return "declined";
    if (result.action === "cancel") return "cancelled";
    if (result.action !== "accept") return "invalid";
    const value = result.content?.[field.name];
    if (field.kind === "checkbox") return value === true ? "confirmed" : "invalid";
    if (typeof value !== "string") return "invalid";
    const typed = normalize(value);
    return typed !== "" && typed === normalize(field.mustEqual) ? "confirmed" : "invalid";
  }
  return {
    confirmWithOutcome,
    async confirm(request) {
      return (await confirmWithOutcome(request)) === "confirmed";
    },
    async confirmAnswer(request) {
      return toConfirmAnswer(await confirmWithOutcome(request));
    },
  };
}
