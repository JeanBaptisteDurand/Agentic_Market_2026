// The pane (spec S7 § 4 and § 5): the groups in order, the 7 states, the three
// seats (dock, inline, widget), on the four surfaces.

import { expect, test } from 'claude-code/testing'

import { LAUNCH, OWNER, SEVEN, THREE, fleet, fleetList, fleetUrl } from './fixtures'
import { SURFACES, install, json, mountPane, start } from './harness'

test('groups the agents by state, To check first, on every surface', async ($, on) => {
  const { clock } = install(on, {
    fleetList: fleetList(SEVEN, [LAUNCH]),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, SEVEN)) },
  })
  await start($, clock)

  for (const surface of SURFACES) {
    const ui = await mountPane($, surface)
    const headers = (await ui.findAll({ text: /^(▸ |▾ )?(To check|Starting|Running|Paused|Stopped) \(\d+\)$/ }))
      .filter(found => found.type !== 'Box')
      .map(found => found.text)
    expect(headers).toEqual(['To check (2)', 'Starting (2)', 'Running (1)', 'Paused (1)', '▸ Stopped (1)'])
    await ui.unmount()
  }
})

test('draws each of the 7 states', async ($, on) => {
  const { clock } = install(on, {
    fleetList: fleetList(SEVEN, [LAUNCH]),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, SEVEN)) },
  })
  await start($, clock)

  for (const surface of SURFACES) {
    const ui = await mountPane($, surface)
    expect((await ui.find({ type: 'Text', text: /dca-run/ }))?.text).toBe('● dca-run · Smart DCA+ · DeepSeek V4.1 Flash')
    expect((await ui.find({ type: 'Text', text: /dca-pause ·/ }))?.text).toStartWith('‖ dca-pause')
    expect(await ui.find({ type: 'Text', text: /paused by the Sentinel/ })).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /dca-error ·/ }))?.text).toStartWith('✕ dca-error')
    expect(await ui.find({ type: 'Text', text: /3\.10 HBAR left/ })).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /dca-off ·/ }))?.text).toStartWith('○ dca-off')
    expect((await ui.find({ type: 'Text', text: /dca-new ·/ }))?.text).toStartWith('◌ dca-new')
    expect((await ui.find({ type: 'Text', text: /Starting 3\/7/ }))?.text).toBe('◌ Starting 3/7: allowances set')
    // Stopped is folded with its count; opening it shows the agent and its allowances at 0.
    expect(await ui.find({ type: 'Text', text: /dca-stop/ })).toBeUndefined()
    await ui.press({ key: 'toggle-stopped' })
    expect((await ui.find({ type: 'Text', text: /dca-stop ·/ }))?.text).toStartWith('■ dca-stop')
    expect(await ui.find({ type: 'Text', text: /allowances 0\.00 USDC/ })).toBeDefined()
    await ui.press({ key: 'toggle-stopped' })
    await ui.unmount()
  }
})

test('the 7th state: No agent, with an example to try', async ($, on) => {
  const { clock } = install(on, {
    fleetList: fleetList([]),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, [])) },
  })
  await start($, clock)

  for (const surface of SURFACES) {
    const ui = await mountPane($, surface)
    expect(await ui.find({ type: 'Text', text: 'No agent' })).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /^No online agent yet/ }))?.text).toBe('No online agent yet.')
    expect(await ui.find({ type: 'Button', key: 'use-example' })).toBeDefined()
    await ui.unmount()

    const widget = await mountPane($, surface, 'widget')
    expect((await widget.find({ type: 'Text' }))?.text).toBe('No online agent yet')
    await widget.unmount()
  }
})

test('dock: the 4 lines of an agent, and the selected row’s buttons only', async ($, on) => {
  const { clock } = install(on, {
    fleetList: fleetList(THREE),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)) },
  })
  await start($, clock)

  for (const surface of SURFACES) {
    const ui = await mountPane($, surface)
    expect((await ui.find({ type: 'Text', text: /^3 agents/ }))?.text).toBe('3 agents · 0.42 USDC today · 1 to check')
    expect(await ui.find({ type: 'Text', text: /updated 9 s ago · source: indexer/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /0\.30 \/ 2\.00 USDC today · max 0\.50 per trade/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /bought 4\.12 HBAR for 0\.30 USDC · 3 min ago/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /next run in 12 min · AI spend 0\.09 \/ 0\.40 USDC/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /watching dca-1, dca-2/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Host verified on Hedera ✓ · expires in 6 d/ })).toBeDefined()
    // To check comes first, so dca-2 (offline) is selected: Stop and Log only.
    const buttons = (await ui.findAll({ type: 'Button' })).map(found => found.key)
    expect(buttons).toEqual(['agent:dca-2', 'stop:dca-2', 'log:dca-2', 'agent:dca-1', 'agent:sentinel-1'])
    // Selecting dca-1 moves the buttons under it: Pause, Stop, Top up, Log.
    await ui.press({ key: 'agent:dca-1' })
    const moved = (await ui.findAll({ type: 'Button' })).map(found => found.key)
    expect(moved).toEqual(['agent:dca-2', 'agent:dca-1', 'pause:dca-1', 'stop:dca-1', 'topup:dca-1', 'log:dca-1', 'agent:sentinel-1'])
    await ui.press({ key: 'agent:dca-2' })
    await ui.unmount()
  }
})

test('each of the 7 states in the inline seat and the widget', async ($, on) => {
  const { clock } = install(on, {
    fleetList: fleetList(SEVEN, [LAUNCH]),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, SEVEN)) },
  })
  await start($, clock)

  for (const surface of SURFACES) {
    const inline = await mountPane($, surface, 'inline')
    const lines = (await inline.findAll({ type: 'Text', text: /^[●‖■✕○◌] / })).map(found => found.text.split(' · ').slice(0, 2).join(' · '))
    expect(lines).toEqual([
      '◌ Starting 3/7: allowances set',
      '✕ dca-error · Error',
      '○ dca-off · Offline',
      '◌ dca-new · Starting',
      '● dca-run · Running',
      '‖ dca-pause · Paused',
    ])
    await inline.press({ key: 'toggle-stopped' })
    expect((await inline.find({ type: 'Text', text: /dca-stop/ }))?.text).toStartWith('■ dca-stop · Stopped')
    await inline.press({ key: 'toggle-stopped' })
    await inline.unmount()

    const widget = await mountPane($, surface, 'widget')
    expect((await widget.find({ type: 'Text' }))?.text).toBe('6 agents · 0.20 USDC · 2 to check')
    expect(await widget.findAll({ type: 'Button' })).toHaveLength(0)
    await widget.unmount()
  }
})

test('inline: one line per agent; widget: a glance and no button', async ($, on) => {
  const { clock } = install(on, {
    fleetList: fleetList(THREE),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)) },
  })
  await start($, clock)

  for (const surface of SURFACES) {
    const inline = await mountPane($, surface, 'inline')
    expect((await inline.find({ type: 'Text', text: /dca-1/ }))?.text).toBe('● dca-1 · Running · 0.30/2.00 USDC · 3 min ago')
    expect((await inline.find({ type: 'Text', text: /dca-2/ }))?.text).toBe('○ dca-2 · Offline · 0.12/2.00 USDC · 3 h ago')
    expect(await inline.find({ type: 'Button', key: 'stop:dca-2' })).toBeDefined()
    await inline.unmount()

    const widget = await mountPane($, surface, 'widget')
    expect((await widget.find({ type: 'Text' }))?.text).toBe('3 agents · 0.42 USDC · 1 to check')
    expect(await widget.findAll({ type: 'Button' })).toHaveLength(0)
    await widget.unmount()
  }
})
