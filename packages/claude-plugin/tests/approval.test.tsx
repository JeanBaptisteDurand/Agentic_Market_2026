// The green light in the detail (spec S7 § 4.3 and § 6, S6 § 2 quinquies,
// docs/contracts/fleet-api.md): a swap request shows the one swap it binds;
// Approve sends its id to `fleet_approve`, whose dialog (rule I15) asks the
// person; once settled, the request reads approved, done or expired, with no
// button.

import { expect, test } from 'claude-code/testing'

import { ORDERS, OWNER, SERVER, SWAP_LINE, TX, agentUrl, detail, fleet, fleetList, fleetUrl, minutes, swapRequest } from './fixtures'
import { SURFACES, install, json, mountPane, start } from './harness'

const WATCH = ORDERS.slice(0, 1)
const withRequests = (approvals: unknown[]) => ({
  fleetList: fleetList(WATCH),
  http: {
    [fleetUrl(OWNER)]: json(fleet(OWNER, WATCH)),
    [agentUrl('order-watch')]: json(detail('order-watch', { approvals })),
  },
})

test('a swap request shows the one swap it binds; Approve asks fleet_approve with its id only', async ($, on) => {
  const { clock, calls } = install(on, {
    ...withRequests([swapRequest()]),
    tools: {
      fleet_approve: {
        json: { ok: true, agent: 'order-watch', id: '3', vault: TX, message: 'Approved: the agent may make this one swap for 30 min' },
      },
    },
  })
  await start($, clock)

  for (const surface of SURFACES) {
    const ui = await mountPane($, surface)
    await ui.press({ key: 'log:order-watch' })
    const line = await ui.find({ type: 'Text', text: /^Approve\? / })
    // Wrapped, never cut: the route and the minimum output are what the owner approves.
    expect(line?.text).toBe(`Approve? ${SWAP_LINE} · expires in 40 min`)
    expect(line?.props.wrap).toBe('wrap')
    expect(line?.props.color).toBe('warning')
    const button = await ui.find({ type: 'Button', key: 'approve:3' })
    expect(button?.props.label).toBe('Approve')
    expect(button?.props.hotkey).toBe('a')

    await ui.press({ key: 'approve:3' })
    const notice = await ui.find({ type: 'Text', text: /^Approve: / })
    expect(notice?.text).toBe('Approve: Approved: the agent may make this one swap for 30 min')
    expect(notice?.props.color).toBe('suggestion')
    expect((await ui.findAll({ type: 'Link', text: '↗' })).map(link => link.props.href)).toContain(TX)
    await ui.press({ key: 'back' })
    await ui.unmount()
  }
  // One call per press, with the agent and the request id: no amount, no confirmation of the mod's own.
  expect(calls.mcp.filter(call => call.tool === 'fleet_approve')).toEqual(
    SURFACES.map(() => ({ server: SERVER, tool: 'fleet_approve', args: { agent: 'order-watch', id: '3' } })),
  )
  expect(calls.fetches.every(fetch => fetch.method === 'GET' && fetch.body === undefined)).toBe(true)
  expect(calls.fills).toEqual([])
})

test('a request the dialog declines signs nothing, says why in words, and stays to approve', async ($, on) => {
  const { clock, calls } = install(on, {
    ...withRequests([swapRequest()]),
    tools: {
      fleet_approve: {
        json: { ok: false, error: { code: 'confirmation-declined', message: 'You declined the dialog: nothing was signed.' } },
        isError: true,
      },
    },
  })
  await start($, clock)

  const ui = await mountPane($, 'terminal')
  await ui.press({ key: 'log:order-watch' })
  await ui.press({ key: 'approve:3' })
  const notice = await ui.find({ type: 'Text', text: /^Approve: / })
  // The MCP's English message, never its JSON.
  expect(notice?.text).toBe('Approve: You declined the dialog: nothing was signed.')
  expect(notice?.props.color).toBe('error')
  expect(await ui.find({ type: 'Button', key: 'approve:3' })).toBeDefined()
  expect(calls.mcp.filter(call => call.tool === 'fleet_approve')).toHaveLength(1)
  await ui.unmount()
})

test('a swap request whose route is not read yet says so, and the dialog shows the route', async ($, on) => {
  const { clock, calls } = install(on, {
    ...withRequests([swapRequest({ swap: null }), swapRequest({ id: '4', swap: { venue: 'V9', tokenIn: '0.0.5449' } })]),
    tools: { fleet_approve: { json: { ok: true, agent: 'order-watch', id: '3', vault: TX, message: 'approved' } } },
  })
  await start($, clock)

  for (const surface of SURFACES) {
    const ui = await mountPane($, surface)
    await ui.press({ key: 'log:order-watch' })
    const lines = (await ui.findAll({ type: 'Text', text: /^Approve\? / })).map(found => found.text)
    expect(lines).toEqual([
      'Approve? one swap of 1.50 USDC (route not read yet: the dialog shows it) · expires in 40 min',
      'Approve? one swap of 1.50 USDC (route not read yet: the dialog shows it) · expires in 40 min',
    ])
    expect(await ui.find({ type: 'Text', text: /SaucerSwap|V9/ })).toBeUndefined()
    await ui.press({ key: 'back' })
    await ui.unmount()
  }
  const ui = await mountPane($, 'vscode')
  await ui.press({ key: 'log:order-watch' })
  await ui.press({ key: 'approve:4' })
  expect(calls.mcp.filter(call => call.tool === 'fleet_approve')).toEqual([
    { server: SERVER, tool: 'fleet_approve', args: { agent: 'order-watch', id: '4' } },
  ])
  await ui.unmount()
})

test('once settled, a request reads approved, done or expired, with no Approve button', async ($, on) => {
  const { clock } = install(on, {
    ...withRequests([
      // A pending status the clock has passed: expired, whatever the cached answer says.
      swapRequest({ id: '5', expiresAt: minutes(-1) }),
      swapRequest({ id: '4', status: 'approved', expiresAt: minutes(28) }),
      swapRequest({ id: '2', status: 'executed', expiresAt: minutes(-20) }),
      swapRequest({ id: '1', status: 'expired', expiresAt: minutes(-80) }),
    ]),
  })
  await start($, clock)

  for (const surface of SURFACES) {
    const ui = await mountPane($, surface)
    await ui.press({ key: 'log:order-watch' })
    expect(await ui.findAll({ type: 'Button', text: 'Approve' })).toHaveLength(0)
    expect(await ui.find({ type: 'Text', text: /^Approve\? / })).toBeUndefined()
    // The newest 3 settled requests, in the API's order.
    const lines = (await ui.findAll({ type: 'Text', text: /^(Approved|Done|Expired): / })).map(found => found.text)
    expect(lines).toEqual([`Expired: ${SWAP_LINE}`, `Approved: ${SWAP_LINE} · usable for 28 min`, `Done: ${SWAP_LINE}`])
    expect((await ui.find({ type: 'Text', text: /^Approved: / }))?.props.color).toBe('success')
    await ui.press({ key: 'back' })
    await ui.unmount()
  }
})

test('a request open in the detail loses its button once its hour is over', async ($, on) => {
  const { clock } = install(on, withRequests([swapRequest({ expiresAt: minutes(1) })]))
  await start($, clock)

  const ui = await mountPane($, 'desktop')
  await ui.press({ key: 'log:order-watch' })
  expect((await ui.find({ type: 'Text', text: /^Approve\? / }))?.text).toBe(`Approve? ${SWAP_LINE} · expires in 1 min`)
  expect(await ui.find({ type: 'Button', key: 'approve:3' })).toBeDefined()
  await clock.advance(75_000)
  expect(await ui.find({ type: 'Button', key: 'approve:3' })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /^Expired: / }))?.text).toBe(`Expired: ${SWAP_LINE}`)
  await ui.unmount()
})

test('with spendVia "chat", Approve only fills the prompt with the request id', { options: { spendVia: 'chat' } }, async ($, on) => {
  const { clock, calls } = install(on, withRequests([swapRequest()]))
  await start($, clock)

  const ui = await mountPane($, 'mobile')
  await ui.press({ key: 'log:order-watch' })
  await ui.press({ key: 'approve:3' })
  expect(calls.fills).toEqual(['Approve request 3 of my online agent order-watch.'])
  expect(calls.mcp.filter(call => call.tool === 'fleet_approve')).toEqual([])
  await ui.unmount()
})
