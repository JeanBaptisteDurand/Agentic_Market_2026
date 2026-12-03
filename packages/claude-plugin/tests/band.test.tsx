// The band's line above the prompt (spec S7 § 4.7), on every surface.

import { expect, test } from 'claude-code/testing'

import { OWNER, THREE, fleet, fleetList, fleetUrl } from './fixtures'
import { SURFACES, install, json, mountBand, start } from './harness'

test('says "3 online agents · 0.42 USDC today · 1 to check"', async ($, on) => {
  const { clock } = install(on, {
    fleetList: fleetList(THREE),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)) },
  })
  await start($, clock)

  for (const surface of SURFACES) {
    const ui = await mountBand($, surface)
    expect((await ui.find({ type: 'Text' }))?.text).toBe('3 online agents · 0.42 USDC today · 1 to check')
    expect(await ui.find({ type: 'Button', key: 'open-pane' })).toBeDefined()
    await ui.unmount()
  }
})

test('a press on the band opens the pane', async ($, on) => {
  const { clock, calls } = install(on, {
    fleetList: fleetList(THREE),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)) },
  })
  await start($, clock)
  calls.opens.length = 0

  const ui = await mountBand($, 'terminal')
  await ui.press({ key: 'open-pane' })
  expect(calls.opens).toEqual(['online-agents'])
  await ui.unmount()
})

test('without agents, it says how to start; before the first read, it draws nothing of its own', async ($, on) => {
  const { clock } = install(on, { fleetList: fleetList([]), http: { [fleetUrl(OWNER)]: json(fleet(OWNER, [])) } })

  const before = await mountBand($, 'terminal')
  expect(await before.find({ type: 'Button', key: 'open-pane' })).toBeUndefined()
  await before.unmount()

  await start($, clock)
  for (const surface of SURFACES) {
    const ui = await mountBand($, surface)
    expect((await ui.find({ type: 'Text' }))?.text).toBe('No online agent yet · type /sealcell')
    await ui.unmount()
  }
})
