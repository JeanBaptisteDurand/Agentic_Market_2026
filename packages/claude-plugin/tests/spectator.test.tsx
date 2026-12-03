// Spectator mode (spec S7 § 4.6): a judge with no agent sees the demo fleet,
// read-only, never an empty pane; the empty state offers an example.

import { expect, test } from 'claude-code/testing'

import { DEMO_OWNER, OWNER, TEMPLATES, TEMPLATES_URL, THREE, fleet, fleetUrl } from './fixtures'
import { SURFACES, install, json, mountPane, start } from './harness'

const DEMO = THREE.slice(0, 1).map(agent => ({ ...agent, name: 'demo-dca' }))

test(
  'a judge with no agent sees the demo fleet read-only, with no button on it',
  { options: { demoOwner: DEMO_OWNER } },
  async ($, on) => {
    // No MCP server and no owner set: the judge's own case.
    const { clock, calls } = install(on, {
      isMcpDown: true,
      http: { [fleetUrl(DEMO_OWNER)]: json(fleet(DEMO_OWNER, DEMO)), [TEMPLATES_URL]: json(TEMPLATES) },
    })
    await start($, clock)

    for (const surface of SURFACES) {
      const ui = await mountPane($, surface)
      expect(await ui.find({ type: 'Text', text: 'No online agent yet.' })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: 'Demo fleet (read-only)' })).toBeDefined()
      expect((await ui.find({ type: 'Text', text: /demo-dca/ }))?.text).toBe('● demo-dca · Smart DCA+ · DeepSeek V4.1 Flash')
      expect(await ui.find({ type: 'Text', text: /0\.30 \/ 2\.00 USDC today/ })).toBeDefined()
      expect(await ui.find({ type: 'Button', text: /Smart DCA\+/ })).toBeDefined()
      // Only the example and the templates are buttons: nothing acts on the demo fleet.
      const buttons = (await ui.findAll({ type: 'Button' })).map(found => found.key)
      expect(buttons).toEqual(['use-example', 'template:Smart DCA+'])
      await ui.unmount()
    }
    expect(calls.mcp.filter(call => call.tool !== 'fleet_list')).toEqual([])
  },
)

test('"Use this example" fills the prompt; a template fills its sentence', async ($, on) => {
  const { clock, calls } = install(on, {
    fleetList: { owner: OWNER, agents: [], launches: [] },
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, [])), [TEMPLATES_URL]: json(TEMPLATES) },
  })
  await start($, clock)

  const ui = await mountPane($, 'desktop')
  await ui.press({ key: 'use-example' })
  await ui.press({ key: 'template:Smart DCA+' })
  expect(calls.fills).toEqual([
    "Launch an agent that buys HBAR every hour when it's cheap, max 2 USDC a day",
    "Buy HBAR every hour when it's cheaper than usual, max 2 USDC a day, for a week.",
  ])
  await ui.unmount()
})

test('without a demo fleet set, the empty state still offers the example', async ($, on) => {
  const { clock } = install(on, { isMcpDown: true })
  await start($, clock)

  for (const surface of SURFACES) {
    const ui = await mountPane($, surface)
    expect(await ui.find({ type: 'Text', text: 'No online agent yet.' })).toBeDefined()
    expect(await ui.find({ type: 'Button', key: 'use-example' })).toBeDefined()
    await ui.unmount()
  }
})
