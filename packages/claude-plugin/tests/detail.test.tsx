// The detail of one agent (spec S7 § 4.3): its rules and their hash, what is
// left of its allowances, its journal with each AI decision named, its
// refusals, its links; read every 15 s while open; the mirror node without
// the indexer.

import { expect, test } from 'claude-code/testing'

import { OWNER, THREE, agentUrl, detail, fleet, fleetList, fleetUrl, journalUrl, minutes, topicMessages } from './fixtures'
import { SURFACES, install, json, mountPane, start } from './harness'

test('shows the rules, the allowances, the journal, the refusals and the links', async ($, on) => {
  const { clock } = install(on, {
    fleetList: fleetList(THREE),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)), [agentUrl('dca-1')]: json(detail('dca-1')) },
  })
  await start($, clock)

  for (const surface of SURFACES) {
    const ui = await mountPane($, surface)
    await ui.press({ key: 'agent:dca-1' })
    await ui.press({ key: 'log:dca-1' })
    expect((await ui.find({ type: 'Text', text: /dca-1 · Running/ }))?.text).toBe('● dca-1 · Running')
    expect(await ui.find({ type: 'Text', text: 'Rules · hash 0xcdcd…cdcd ✓ matches policyOf' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '  tokens.0.0.5449.dailyCap: 2' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '  13.70 USDC · 0.0.5449' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Journal (last 2)' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '  3 min ago · bought 4.12 HBAR for 0.30 USDC' })).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /AI decision/ }))?.text).toBe(
      '    AI decision (DeepSeek V4.1 Flash): Price 4% under its 7-day average; size kept under the per-trade max.',
    )
    const refusal = await ui.find({ type: 'Text', text: '  30 min ago · Refused by vault: 200 > daily cap (test)' })
    expect(refusal?.props.color).toBe('error')
    const links = (await ui.findAll({ type: 'Link' })).map(link => link.children.join(''))
    expect(links).toEqual(expect.arrayContaining(['vault ↗', 'identity ↗', 'host admission ↗', 'orders ↗']))
    expect(await ui.find({ type: 'Button', key: 'testVault:dca-1' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^source: indexer · updated/ })).toBeDefined()
    await ui.press({ key: 'back' })
    expect(await ui.find({ type: 'Text', text: /^3 agents/ })).toBeDefined()
    // The selection is the session's: select another row before the next surface.
    await ui.press({ key: 'agent:dca-2' })
    await ui.unmount()
  }
})

test('is read again every 15 s while open, and no more once closed', async ($, on) => {
  const { clock, calls } = install(on, {
    fleetList: fleetList(THREE),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)), [agentUrl('dca-1')]: json(detail('dca-1')) },
  })
  await start($, clock)
  const reads = (): number => calls.fetches.filter(fetch => fetch.url === agentUrl('dca-1')).length

  const ui = await mountPane($, 'terminal')
  await ui.press({ key: 'agent:dca-1' })
  await ui.press({ key: 'log:dca-1' })
  expect(reads()).toBe(1)
  await clock.advance(15_000)
  expect(reads()).toBe(2)
  await ui.press({ key: 'back' })
  await clock.advance(30_000)
  expect(reads()).toBe(2)
  await ui.unmount()
})

test('without the indexer, reads the journal on the mirror node and says so', async ($, on) => {
  const { clock } = install(on, {
    fleetList: fleetList(THREE),
    http: {
      [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)),
      [agentUrl('dca-1')]: { status: 502 },
      [journalUrl('0.0.6003')]: json(
        topicMessages([{ at: minutes(-4), json: { decision: 'bought 4.12 HBAR', reason: 'under the 7-day average' } }]),
      ),
    },
  })
  await start($, clock)

  const ui = await mountPane($, 'desktop')
  await ui.press({ key: 'agent:dca-1' })
  await ui.press({ key: 'log:dca-1' })
  expect(await ui.find({ type: 'Text', text: '  4 min ago · bought 4.12 HBAR' })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /AI decision/ }))?.text).toBe(
    '    AI decision (DeepSeek V4.1 Flash): under the 7-day average',
  )
  expect(await ui.find({ type: 'Text', text: /^source: mirror node/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'indexer: HTTP 502' })).toBeDefined()
  await ui.unmount()
})
