// The threshold order (spec S6 § 2 quater) in the pane, in each state it can
// have: watching, filled once and closed by the host's final stop, ended at
// its date; the final stop seen live; the agent templates as the API lists
// them (the threshold order, the data seller, the green light only when
// listed); the draft card naming the host's AI model, or none.

import { expect, test } from 'claude-code/testing'

import { ORDERS, OWNER, SERVER, TEMPLATES_URL, agentUrl, apiTemplates, detail, fleet, fleetList, fleetUrl, minutes, orderAgent } from './fixtures'
import { SURFACES, install, json, mountPane, nextTick, start } from './harness'

test('a threshold order in each state: watching, filled once and closed, ended', async ($, on) => {
  const { clock } = install(on, {
    fleetList: fleetList(ORDERS),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, ORDERS)), [agentUrl('order-filled')]: json(detail('order-filled')) },
  })
  await start($, clock)

  for (const surface of SURFACES) {
    const ui = await mountPane($, surface)
    // The day's spend counts the filled order; "agents" counts those not stopped.
    expect((await ui.find({ type: 'Text', text: /USDC today/ }))?.text).toBe('1 agent · 1.00 USDC today')
    // Watching: no AI, so no AI model and no AI spend; the next look is its 30-minute turn.
    expect((await ui.find({ type: 'Text', text: /order-watch/ }))?.text).toBe('● order-watch · Threshold order')
    expect(await ui.find({ type: 'Text', text: '  0.00 / 1.00 USDC today · max 1.00 per trade' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '  Watch · 2 min ago' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '  next run in 28 min' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /AI spend/ })).toBeUndefined()
    const buttons = (await ui.findAll({ type: 'Button' })).map(found => found.key)
    expect(buttons).toEqual(['agent:order-watch', 'pause:order-watch', 'stop:order-watch', 'topup:order-watch', 'log:order-watch', 'toggle-stopped'])

    // Filled once and ended: both Stopped, folded; opened, each says what is left of its allowance.
    expect((await ui.find({ type: 'Button', key: 'toggle-stopped' }))?.text).toBe('▸ Stopped (2)')
    expect(await ui.find({ type: 'Text', text: /order-filled/ })).toBeUndefined()
    await ui.press({ key: 'toggle-stopped' })
    expect((await ui.find({ type: 'Text', text: /order-filled ·/ }))?.text).toBe('■ order-filled · Threshold order')
    expect((await ui.find({ type: 'Text', text: /order-ended ·/ }))?.text).toBe('■ order-ended · Threshold order')
    const left = (await ui.findAll({ type: 'Text', text: /^ {2}allowances / })).map(found => found.text)
    expect(left).toEqual(['  allowances 0.00 USDC', '  allowances 1.00 USDC'])
    expect(await ui.find({ type: 'Text', text: '  Stop · 5 min ago' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /next run/ })).toBeDefined()
    expect((await ui.findAll({ type: 'Text', text: /next run/ })).length).toBe(1)

    // A stopped order has its log only: no pause, stop, top up nor vault test.
    await ui.press({ key: 'agent:order-filled' })
    expect((await ui.findAll({ type: 'Button' })).map(found => found.key).filter(key => key?.endsWith(':order-filled'))).toEqual([
      'agent:order-filled',
      'log:order-filled',
    ])
    await ui.press({ key: 'log:order-filled' })
    expect((await ui.find({ type: 'Text', text: /order-filled · Stopped/ }))?.text).toBe('■ order-filled · Stopped')
    expect(await ui.find({ type: 'Text', text: 'Threshold order · since 5 min' })).toBeDefined()
    expect((await ui.findAll({ type: 'Button' })).map(found => found.key)).toEqual(['back'])
    expect(await ui.find({ type: 'Text', text: '  0.00 USDC · 0.0.5449' })).toBeDefined()
    // The selection is the session's: select the watching order again before the next surface.
    await ui.press({ key: 'back' })
    await ui.press({ key: 'agent:order-watch' })
    await ui.press({ key: 'toggle-stopped' })
    await ui.unmount()

    const inline = await mountPane($, surface, 'inline')
    expect((await inline.find({ type: 'Text', text: /order-watch/ }))?.text).toBe('● order-watch · Running · 0.00/1.00 USDC · 2 min ago')
    expect((await inline.find({ type: 'Button', key: 'toggle-stopped' }))?.text).toBe('▸ Stopped (2)')
    await inline.unmount()

    const widget = await mountPane($, surface, 'widget')
    expect((await widget.find({ type: 'Text' }))?.text).toBe('1 agent · 1.00 USDC')
    await widget.unmount()
  }
})

test("the host's final stop shows the order Stopped at once: a toast, no alert", async ($, on) => {
  const { clock, calls, world } = install(on, {
    fleetList: fleetList([orderAgent('order-1', 'running')]),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, [orderAgent('order-1', 'running')])) },
  })
  await start($, clock)

  // Filled once: the indexer reads the host's final `stop` decision; the vault is not killed, and
  // this time the indexer could not read the allowance left.
  world.http[fleetUrl(OWNER)] = json(
    fleet(OWNER, [
      orderAgent('order-1', 'stopped', {
        isStopped: false,
        stateSince: minutes(0),
        budget: {
          tokens: [{ tokenId: '0.0.5449', symbol: 'USDC', spentToday: '1.00', dailyCap: '1.00', maxPerOperation: '1.00', allowanceLeft: null }],
          aiSpentToday: '0.00',
          topUpDailyCap: '0.00',
          hbarBalance: '24.10',
        },
        lastAction: { text: 'Stop', at: minutes(0), link: 'https://hashscan.io/testnet/topic/0.0.6003' },
        nextTurn: null,
      }),
    ]),
  )
  await nextTick(clock)
  expect(calls.toasts).toEqual(['order-1: Running → Stopped', 'order-1: Stop ↗'])
  expect(calls.notifies).toEqual([])
  expect(calls.statuses.every(status => status === undefined)).toBe(true)

  for (const surface of SURFACES) {
    const ui = await mountPane($, surface)
    expect((await ui.find({ type: 'Button', key: 'toggle-stopped' }))?.text).toBe('▸ Stopped (1)')
    await ui.press({ key: 'toggle-stopped' })
    // Unknown is never drawn as 0.
    expect(await ui.find({ type: 'Text', text: '  allowances USDC not read' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /0\.00 USDC$/ })).toBeUndefined()
    await ui.press({ key: 'toggle-stopped' })
    await ui.unmount()
  }
})

test('the templates are those the API lists: the threshold order, the data seller, the green light only when listed', async ($, on) => {
  const { clock, calls, world } = install(on, {
    fleetList: fleetList([]),
    http: {
      [fleetUrl(OWNER)]: json(fleet(OWNER, [])),
      [TEMPLATES_URL]: json(apiTemplates(['smart-dca-plus', 'sentinel', 'threshold-order'])),
    },
  })
  await start($, clock)

  for (const surface of SURFACES) {
    const ui = await mountPane($, surface)
    expect((await ui.findAll({ type: 'Button' })).map(found => found.key)).toEqual([
      'use-example',
      'template:Smart DCA+',
      'template:Sentinel',
      'template:Threshold order',
    ])
    expect((await ui.find({ type: 'Button', key: 'template:Threshold order' }))?.text).toBe(
      'Threshold order · Buy 1 USDC of HBAR if it drops 1 % below now, until Sunday',
    )
    expect(await ui.find({ text: /Green light|snapshot/ })).toBeUndefined()
    await ui.unmount()
  }

  // Once a soft-limited order and the data seller have run, the API lists them; the pane follows.
  world.http[TEMPLATES_URL] = json(apiTemplates(['smart-dca-plus', 'sentinel', 'data-seller', 'threshold-order', 'green-light']))
  await nextTick(clock)
  for (const surface of SURFACES) {
    const ui = await mountPane($, surface)
    // The data seller is a machine of its own (fleet_plan cannot launch it): listed, with no button.
    expect((await ui.findAll({ type: 'Button' })).map(found => found.key)).toEqual([
      'use-example',
      'template:Smart DCA+',
      'template:Sentinel',
      'template:Threshold order',
      'template:Green light',
    ])
    expect((await ui.find({ type: 'Text', text: /^Hedera DeFi snapshot/ }))?.text).toBe(
      'Hedera DeFi snapshot · a machine that sells to other agents: buy its snapshot, nothing to launch',
    )
    // No domain chosen yet (the placeholder API base): no link to its page.
    expect(await ui.find({ type: 'Link', text: /See it/ })).toBeUndefined()
    await ui.unmount()
  }

  const ui = await mountPane($, 'desktop')
  await ui.press({ key: 'template:Threshold order' })
  await ui.press({ key: 'template:Green light' })
  expect(calls.fills).toEqual([
    'Buy 1 USDC of HBAR if it drops 1 % below now, until Sunday',
    'Buy 1.5 USDC of HBAR if it drops 1 % below now, until Sunday. Above 1 USDC, ask me first.',
  ])
  // A template only fills the prompt: nothing is planned, launched or spent from the list.
  expect(calls.mcp.filter(call => call.tool !== 'fleet_list')).toEqual([])
  await ui.unmount()
})

test("the draft card names the host's AI model, or says the agent has none", async ($, on) => {
  const { clock, calls } = install(on, {
    fleetList: fleetList([]),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, [])) },
    tools: { fleet_launch: { json: { ok: true, message: 'launching' } } },
  })
  // What fleet_plan answers (fleet-tools.md): `{ ok, draft }`, the host's model in `aiModel`.
  let answer: unknown = null
  on('tool.call', () => ({ result: [], text: JSON.stringify(answer) }))
  await start($, clock)

  answer = {
    ok: true,
    draft: {
      draftId: 'draft-7f3a9c',
      summary: 'Draft: Smart DCA+ · 0.50/trade · 2.00/day · 7 days · total budget 14 USDC + 2.80 USDC AI (24/day × 0.015) + 25 HBAR',
      template: 'Smart DCA+',
      aiModel: 'GLM-5.3',
      maxPerOperation: '0.50',
      dailyCap: '2.00',
      days: 7,
      budgetUsdc: '14',
      budgetAiUsdc: '2.80',
      budgetHbar: '25',
    },
  }
  await $.tool.call({ tool: 'mcp__plugin_sealcell_sealcell__fleet_plan', instruction: 'buy HBAR when cheap' })
  for (const surface of SURFACES) {
    const ui = await mountPane($, surface)
    expect((await ui.find({ type: 'Text', text: /^Draft: / }))?.text).toBe(
      'Draft: Smart DCA+ · 0.50/trade · 2.00/day · 7 days · total budget 14 USDC + 2.80 USDC AI (24/day × 0.015) + 25 HBAR',
    )
    expect(await ui.find({ type: 'Text', text: 'AI model: GLM-5.3' })).toBeDefined()
    await ui.unmount()
  }

  answer = {
    ok: true,
    draft: {
      draftId: 'draft-order-1',
      summary: 'Draft: Threshold order · buy 1.00 USDC of HBAR once at −1 % · until 2026-12-06 · total budget 1 USDC + 25 HBAR',
      template: 'Threshold order',
      aiModel: null,
      maxPerOperation: '1.00',
      dailyCap: '1.00',
      days: 2,
      budgetUsdc: '1',
      budgetAiUsdc: '0',
      budgetHbar: '25',
    },
  }
  await $.tool.call({ tool: 'mcp__plugin_sealcell_sealcell__fleet_plan', instruction: 'Buy 1 USDC of HBAR if it drops 1 % below now, until Sunday' })
  for (const surface of SURFACES) {
    const ui = await mountPane($, surface)
    expect((await ui.find({ type: 'Text', text: /^Draft: / }))?.text).toStartWith('Draft: Threshold order · buy 1.00 USDC of HBAR once')
    expect(await ui.find({ type: 'Text', text: 'No AI: it follows its rule alone' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /GLM/ })).toBeUndefined()
    await ui.unmount()
  }

  const ui = await mountPane($, 'terminal')
  await ui.press({ key: 'draft-launch' })
  expect(calls.mcp.filter(call => call.tool === 'fleet_launch')).toEqual([
    { server: SERVER, tool: 'fleet_launch', args: { draftId: 'draft-order-1' } },
  ])
  await ui.unmount()
})
