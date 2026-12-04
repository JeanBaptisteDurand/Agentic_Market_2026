// Red team goal 2, S1 (docs/security-review.md): anyone can create a token on
// Hedera and name it. The pane names a token the product does not know by its
// id (the sdk's rule, copied in hooks/model.ts), on every seat and surface, so
// it never reads as USDC; "USDC today" adds up only the two test USDCs.

import { expect, test } from 'claude-code/testing'

import { OWNER, agentUrl, apiAgent, detail, fleet, fleetList, fleetUrl, minutes } from './fixtures'
import { SURFACES, install, json, mountPane, start } from './harness'

const ODD = '0.0.7777777'

const squat = apiAgent('dca-odd', 'running', {
  budget: {
    tokens: [{ tokenId: ODD, symbol: 'USDC', spentToday: 0.3, dailyCap: 2, maxPerOperation: 0.5, allowanceLeft: 1.7 }],
    aiSpentToday: 0,
    topUpDailyCap: 0,
    hbarBalance: 21.5,
  },
})

test('a token the product does not know shows its id in the dock, the inline row, the detail and an approval', async ($, on) => {
  const { clock } = install(on, {
    fleetList: fleetList([squat]),
    http: {
      [fleetUrl(OWNER)]: json(fleet(OWNER, [squat])),
      [agentUrl('dca-odd')]: json(
        detail('dca-odd', { approvals: [{ id: '5', amount: 3, symbol: 'USDC', tokenId: ODD, status: 'pending', expiresAt: minutes(12) }] }),
      ),
    },
  })
  await start($, clock)

  for (const surface of SURFACES) {
    const ui = await mountPane($, surface)
    // Not USDC: the counter adds nothing for it.
    expect((await ui.find({ type: 'Text', text: /^1 agent/ }))?.text).toBe('1 agent · 0.00 USDC today')
    expect(await ui.find({ type: 'Text', text: new RegExp(`\\[${ODD.replace(/\./g, '\\.')}\\] 0\\.30 / 2\\.00 today · max 0\\.50 per trade`) })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /0\.30 \/ 2\.00 USDC/ })).toBeUndefined()
    await ui.press({ key: 'log:dca-odd' })
    expect(await ui.find({ text: new RegExp(`\\[${ODD.replace(/\./g, '\\.')}\\] 1\\.70`) })).toBeDefined()
    expect(await ui.find({ text: /1\.70 USDC/ })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: /^Approve\? / }))?.text).toBe(`Approve? 3.00 USDC (${ODD}) · expires in 12 min`)
    await ui.press({ key: 'back' })
    await ui.unmount()

    const inline = await mountPane($, surface, 'inline')
    expect((await inline.find({ type: 'Text', text: /dca-odd/ }))?.text).toBe(`● dca-odd · Running · [${ODD}] 0.30/2.00 · 3 min ago`)
    await inline.unmount()
  }
})
