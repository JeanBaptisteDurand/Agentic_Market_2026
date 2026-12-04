// Red team goal 2, S1: the pane names tokens by the sdk's rule. A mod cannot import
// workspace packages, so hooks/model.ts holds a copy; this checks the copy gives the
// sdk's answers on every id and symbol below, and that the pane's lines use it.
import { describe, expect, it } from 'vitest'

import {
  KNOWN_TOKEN_IDS as SDK_KNOWN_IDS,
  KNOWN_TOKENS as SDK_KNOWN,
  USDC_TOKEN_IDS as SDK_USDC_IDS,
  tokenAmountsInRow as sdkTokenAmountsInRow,
  tokenUnit as sdkTokenUnit,
} from '../../sdk/src/tokens.ts'
import type { FleetAgent } from '../types'
import { KNOWN_TOKEN_SYMBOLS, USDC_TOKEN_IDS, agentLines, allowanceText, approvalLine, compactLine, parseAgentDetail, parseFleetAgent, summarize, tokenAmountsInRow, tokenUnit } from '../hooks/model'

const ODD = '0.0.7777777'
const IDS = ['0.0.429274', '0.0.5449', '0.0.15058', ODD, '0.0.1', '0.0.54490', 'constructor', '__proto__', '', null, undefined]
const SYMBOLS = ['USDC', 'UCSD', 'WHBAR', 'HBAR', ODD, '', ' ', null, undefined]

describe("the pane's copy of the sdk's token rule", () => {
  it('knows the same tokens with the same symbols', () => {
    expect(Object.keys(KNOWN_TOKEN_SYMBOLS).sort()).toEqual([...SDK_KNOWN_IDS].sort())
    for (const token of SDK_KNOWN) expect(KNOWN_TOKEN_SYMBOLS[token.tokenId]).toBe(token.symbol)
    expect([...USDC_TOKEN_IDS].sort()).toEqual([...SDK_USDC_IDS].sort())
  })

  it('gives the same label on every id and symbol', () => {
    for (const id of IDS) {
      expect(tokenAmountsInRow('0.30 / 2.00', id), String(id)).toBe(sdkTokenAmountsInRow('0.30 / 2.00', id))
      for (const symbol of SYMBOLS) expect(tokenUnit(id, symbol), `${id} / ${symbol}`).toBe(sdkTokenUnit(id, symbol))
    }
  })
})

const NOW = Date.parse('2026-12-04T12:00:00Z')

function agentWith(tokenId: string, symbol: string | undefined, spentToday = 1): FleetAgent {
  const parsed = parseFleetAgent({
    name: 'dca-1',
    template: 'Smart DCA+',
    state: 'running',
    budget: {
      tokens: [{ tokenId, ...(symbol !== undefined ? { symbol } : {}), spentToday, dailyCap: 2, maxPerOperation: 0.5, allowanceLeft: 1 }],
      aiSpentToday: 0,
      topUpDailyCap: 0,
      hbarBalance: 20,
    },
  })
  if (parsed === null) throw new Error('fixture')
  return parsed
}

describe("the pane's lines with a token the product does not know", () => {
  it('the budget, the one-line row and the allowance show its id; a known token keeps its symbol', () => {
    const odd = agentWith(ODD, 'USDC')
    expect(agentLines(odd, NOW).budget).toBe(`[${ODD}] 1.00 / 2.00 today · max 0.50 per trade`)
    expect(compactLine(odd, NOW)).toContain(`[${ODD}] 1.00/2.00`)
    expect(compactLine(odd, NOW)).not.toContain('USDC')
    expect(allowanceText(odd.budget!.tokens[0]!)).toBe(`[${ODD}] 1.00`)
    expect(allowanceText({ ...odd.budget!.tokens[0]!, allowanceLeft: null })).toBe(`[${ODD}] not read`)
    const known = agentWith('0.0.5449', 'USDC')
    expect(agentLines(known, NOW).budget).toBe('1.00 / 2.00 USDC today · max 0.50 per trade')
    expect(allowanceText(known.budget!.tokens[0]!)).toBe('1.00 USDC')
  })

  it('a token without a symbol is never read as USDC', () => {
    const bare = agentWith(ODD, undefined)
    expect(bare.budget!.tokens[0]!.symbol).toBe('')
    expect(allowanceText(bare.budget!.tokens[0]!)).toBe(`[${ODD}] 1.00`)
    expect(agentLines(bare, NOW).budget).not.toContain('USDC')
  })

  it('a row cut at its end never reads an unknown token as a known one (0.0.54491 cut is 0.0.5449)', () => {
    const lookAlike = '0.0.54491'
    const agent = { ...agentWith(lookAlike, 'USDC'), state: 'stopped' as const }
    const lines = agentLines(agent, NOW)
    for (const row of [lines.budget, lines.next, compactLine(agent, NOW)]) {
      expect(row, row).toContain(`[${lookAlike}]`)
      expect(row, row).not.toContain('USDC')
      // The id comes before any amount, so a cut at the end takes the amounts first.
      expect(row.indexOf(`[${lookAlike}]`), row).toBeLessThan(row.search(/\d\.\d\d/))
    }
  })

  it('"USDC today" adds up only the two test USDCs', () => {
    expect(summarize([agentWith(ODD, 'USDC', 5), agentWith('0.0.5449', 'USDC', 1), agentWith('0.0.429274', 'USDC', 0.5)]).spentToday).toBe(1.5)
  })

  it('an approval names its token by id when the product does not know it, and the swap output too', () => {
    const detail = parseAgentDetail({
      name: 'dca-1',
      approvals: [
        { id: '7', amount: '3', symbol: 'USDC', tokenId: ODD, expiresAt: '2026-12-04T12:10:00Z' },
        { id: '8', amount: '3', expiresAt: '2026-12-04T12:10:00Z' },
        {
          id: '9',
          amount: '1.5',
          symbol: 'USDC',
          action: 'swap',
          expiresAt: '2026-12-04T12:10:00Z',
          swap: { venue: 'V1', path: '0x', tokenIn: '0.0.5449', tokenOut: ODD, symbolOut: 'WHBAR', minimumOut: '2' },
        },
      ],
    })
    const lines = (detail?.approvals ?? []).map(a => approvalLine(a, NOW))
    expect(lines).toEqual([
      `Approve? 3.00 USDC (${ODD}) · expires in 10 min`,
      'Approve? 3.00 token (token id not given) · expires in 10 min',
      `Approve? one swap of 1.50 USDC: 0.0.5449 → ${ODD} on SaucerSwap V1, at least 2 WHBAR (${ODD}) out · expires in 10 min`,
    ])
  })
})
