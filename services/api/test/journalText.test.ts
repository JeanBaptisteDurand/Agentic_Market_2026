import { describe, expect, it } from "vitest";
import { refusalCause, refusalText } from "../src/journalText.ts";

const tokens = () => ({ decimals: 6, symbol: "USDC" }) as never;
const refusal = (reason: string, refusedBy: "vault" | "allowance") =>
  ({ v: 1, type: "refusal", turn: 1, refusedBy, reason, amount: null, tokenId: null, txId: null, test: false }) as never;

describe("refusalCause: a refusal's cause in our words", () => {
  it("says a token transfer failed when the token call failed without a reason, not that the allowance was too low", () => {
    // the host's text for the first top-up that ran out of gas on testnet (5/12): the allowance was fine
    expect(refusalCause("refused by allowance: token call reverted")).toBe("token transfer failed");
    expect(refusalCause("refused by allowance: token call did not return true")).toBe("token transfer failed");
  });

  it("reads the cause without the host's prefix: the prefix names the barrier, not the cause", () => {
    expect(refusalCause("refused by allowance: something new")).toBe("spend refused");
    expect(refusalCause("refused by allowance: SPENDER_DOES_NOT_HAVE_ALLOWANCE")).toBe("allowance too low");
  });

  it("keeps the causes it can name", () => {
    expect(refusalCause("refused by vault: over daily cap")).toBe("> daily cap");
    expect(refusalCause("refused by vault: over top-up cap")).toBe("> top-up cap");
  });
});

describe("refusalText: the line on the site", () => {
  it("names no barrier for a failed token call, and keeps the barrier otherwise", () => {
    expect(refusalText(refusal("refused by allowance: token call reverted", "allowance"), tokens)).toBe("Refused: token transfer failed");
    expect(refusalText(refusal("refused by vault: over daily cap", "vault"), tokens)).toBe("Refused by vault: > daily cap");
  });
});
