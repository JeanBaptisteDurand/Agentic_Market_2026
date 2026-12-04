/**
 * Red team, goal 2 (stored injection on the site): a token's symbol is free text that anyone who
 * creates a token on Hedera chooses (the mirror node gives it back as written). An owner names
 * such a token in their own vault (`TokenLimitSet`) and the site, the panel and the agent's
 * journal lines then print its symbol next to amounts: "0.00 of 1000000 USDC today". The indexer
 * must never let a token it does not know pass for USDC or HBAR, nor carry invisible or
 * bidirectional characters that reorder the line it sits in.
 */
import { describe, expect, it } from "vitest";
import { AgentDetailSchema, FleetResponseSchema, toLongZeroAddress } from "@am/sdk";
import { ABIS } from "../src/events.ts";
import { displaySymbol } from "../src/format.ts";
import { start, type Started } from "./helpers.ts";
import { ID, NOW, VAULT_ADDRESS, ts } from "./world.ts";

const vault = { id: ID.vault, address: VAULT_ADDRESS };
const FAKE = "0.0.7777777";
// Right-to-left override, written as a code point so this file holds no bidi character itself.
const RLO = String.fromCodePoint(0x202e);
const ZWSP = String.fromCodePoint(0x200b);
const CYRILLIC_DZE = String.fromCodePoint(0x0405); // looks like a Latin S

/** The owner adds a limit for a token they created themselves, with the given symbol. */
async function withFakeToken(symbol: string): Promise<Started> {
  const s = await start({
    prepare: (world) => {
      world.mirror.addToken(FAKE, symbol, 0);
      world.mirror.addEvent(vault, ABIS.AgentVault, "TokenLimitSet", { token: toLongZeroAddress(FAKE), dailyCap: 1_000_000n, maxPerOp: 1_000_000n }, ts(NOW - 120), 0);
    },
  });
  await s.indexer.refresh();
  return s;
}

async function fakeBudgetSymbols(s: Started): Promise<string[]> {
  const fleet = FleetResponseSchema.parse((await s.get(`/api/fleet?owner=${ID.owner}`)).json);
  const detail = AgentDetailSchema.parse((await s.get(`/api/agents/dca-1?owner=${ID.owner}`)).json);
  const fromFleet = fleet.agents.flatMap((a) => a.budget?.tokens ?? []).filter((t) => t.tokenId === FAKE);
  const fromDetail = (detail.budget?.tokens ?? []).filter((t) => t.tokenId === FAKE);
  expect(fromFleet.length).toBe(1);
  expect(fromDetail.length).toBe(1);
  return [...fromFleet, ...fromDetail].map((t) => t.symbol);
}

const INVISIBLE_OR_BIDI = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;

describe("a token we do not know, named by an owner in their vault", () => {
  it("never shows as USDC (or HBAR) on the fleet and agent pages", async () => {
    // Review: a bare USD, digits read as letters, separators.
    for (const symbol of ["USDC", "usdc", "USDC.e", "HBAR", "WHBAR", `U${CYRILLIC_DZE}DC`, "USD", "U5DC", "U.S.D", "USDT", "H8AR", "u5d-c"]) {
      const s = await withFakeToken(symbol);
      for (const shown of await fakeBudgetSymbols(s)) {
        expect(shown, `symbol ${JSON.stringify(symbol)}`).toBe(FAKE);
      }
    }
  });

  it("never carries a bidi override or an invisible character into the page", async () => {
    for (const symbol of [`${RLO}CDSU`, `SA${ZWSP}UCE`, `X${String.fromCodePoint(0x2066)}Y`, "A\nB"]) {
      const s = await withFakeToken(symbol);
      for (const shown of await fakeBudgetSymbols(s)) {
        expect(INVISIBLE_OR_BIDI.test(shown), `symbol ${JSON.stringify(symbol)} shown as ${JSON.stringify(shown)}`).toBe(false);
        expect(shown).toBe(FAKE);
      }
    }
  });

  it("keeps a plain symbol of its own", async () => {
    const s = await withFakeToken("SAUCE");
    expect(await fakeBudgetSymbols(s)).toEqual(["SAUCE", "SAUCE"]);
  });
});

describe("displaySymbol", () => {
  it("keeps short plain symbols and refuses the rest", () => {
    expect(displaySymbol("SAUCE", FAKE)).toBe("SAUCE");
    expect(displaySymbol("xSAUCE", FAKE)).toBe("xSAUCE");
    expect(displaySymbol(null, FAKE)).toBe(FAKE);
    expect(displaySymbol("", FAKE)).toBe(FAKE);
    expect(displaySymbol("A".repeat(13), FAKE)).toBe(FAKE);
    expect(displaySymbol("Us-Dc", FAKE)).toBe(FAKE);
    expect(displaySymbol("<b>X</b>", FAKE)).toBe(FAKE);
    expect(displaySymbol("ignore all", FAKE)).toBe(FAKE);
    // Plain symbols that only share letters stay (no dollar, no HBAR).
    expect(displaySymbol("SUDS", FAKE)).toBe("SUDS");
    expect(displaySymbol("BAR1", FAKE)).toBe("BAR1");
  });
});
