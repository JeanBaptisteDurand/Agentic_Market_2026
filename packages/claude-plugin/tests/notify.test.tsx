// Telling the person (spec S7 § 4.7 and § 11): a toast for a trade and for a
// refusal, a native notification only when an agent turns "to check" (a toast
// where none can show), the status line for alerts only, and the pane opening
// by itself only where it fits.

import { expect, test } from 'claude-code/testing'

import { OWNER, SEVEN, THREE, TX, apiAgent, fleet, fleetList, fleetUrl, minutes } from './fixtures'
import { install, json, nextTick, start } from './harness'

const withDca1 = (more: { [key: string]: unknown }): { [key: string]: unknown }[] =>
  THREE.map(agent => (agent.name === 'dca-1' ? { ...agent, ...more } : agent))

test('the first read is quiet; a new journal message then makes a toast', async ($, on) => {
  const { clock, calls, world } = install(on, {
    fleetList: fleetList(THREE),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)) },
  })
  await start($, clock)
  expect(calls.toasts).toEqual([])

  world.http[fleetUrl(OWNER)] = json(
    fleet(OWNER, withDca1({ lastAction: { text: 'bought 2.00 HBAR for 0.15 USDC', at: minutes(0), link: TX } })),
  )
  await nextTick(clock)
  expect(calls.toasts).toEqual(['dca-1: bought 2.00 HBAR for 0.15 USDC ↗'])
})

test('a refusal by the vault makes a toast, marked test for the demo one', async ($, on) => {
  const { clock, calls, world } = install(on, {
    fleetList: fleetList(THREE),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)) },
  })
  await start($, clock)

  world.http[fleetUrl(OWNER)] = json(
    fleet(
      OWNER,
      withDca1({
        lastAction: { text: 'Refused by vault: 200 > daily cap', at: minutes(0), link: TX, isRefusal: true, isTest: true },
      }),
    ),
  )
  await nextTick(clock)
  expect(calls.toasts).toEqual(['dca-1: Refused by vault: 200 > daily cap (test) ↗'])
  expect(calls.notifies).toEqual([])
})

test('an agent turning to check raises a notification', async ($, on) => {
  const { clock, calls, world } = install(on, {
    fleetList: fleetList(THREE),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)) },
  })
  await start($, clock)

  world.http[fleetUrl(OWNER)] = json(fleet(OWNER, withDca1({ state: 'offline' })))
  await nextTick(clock)
  expect(calls.notifies).toEqual(['dca-1 offline'])
  expect(calls.toasts).toEqual([])
})

test('where no notification can show (desktop, VS Code), it falls back to a toast', async ($, on) => {
  const { clock, calls, world } = install(on, {
    fleetList: fleetList(THREE),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)) },
    notify: 'no-surface',
  })
  await start($, clock)

  world.http[fleetUrl(OWNER)] = json(
    fleet(OWNER, withDca1({ alerts: [{ kind: 'refusal', text: 'Refused by vault: recipient not allowed' }] })),
  )
  await nextTick(clock)
  expect(calls.notifies).toEqual(['dca-1 refused: Refused by vault: recipient not allowed'])
  expect(calls.toasts).toEqual(['dca-1 refused: Refused by vault: recipient not allowed'])
})

test('a state change makes a toast; a launch that starts running says so', async ($, on) => {
  const { clock, calls, world } = install(on, {
    fleetList: fleetList(SEVEN),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, SEVEN)) },
  })
  await start($, clock)

  const next = SEVEN.map(agent =>
    agent.name === 'dca-run' ? { ...agent, state: 'paused' } : agent.name === 'dca-new' ? { ...agent, state: 'running' } : agent,
  )
  world.http[fleetUrl(OWNER)] = json(fleet(OWNER, next))
  await nextTick(clock)
  expect(calls.toasts).toEqual(['dca-run: Running → Paused', 'dca-new is running'])
})

test('the status line carries alerts only, and is cleared once none is left', async ($, on) => {
  const { clock, calls, world } = install(on, {
    fleetList: fleetList(THREE),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)) },
  })
  await start($, clock)
  expect(calls.statuses).toEqual(['1 agent offline'])

  world.http[fleetUrl(OWNER)] = json(fleet(OWNER, [apiAgent('dca-1', 'running')]))
  await nextTick(clock)
  expect(calls.statuses).toEqual(['1 agent offline', undefined])
})

test('the pane opens by itself when the owner has agents; where it cannot, a toast says /sealcell', async ($, on) => {
  const { clock, calls } = install(on, {
    fleetList: fleetList(THREE),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)) },
    isOpenPlaced: false,
  })
  await start($, clock)
  expect(calls.opens).toEqual(['online-agents'])
  expect(calls.toasts).toEqual(['Your agents: type /sealcell'])
})

test('without agents, the pane does not open by itself', async ($, on) => {
  const { clock, calls } = install(on, { fleetList: fleetList([]), http: { [fleetUrl(OWNER)]: json(fleet(OWNER, [])) } })
  await start($, clock)
  expect(calls.opens).toEqual([])
  expect(calls.toasts).toEqual([])
})
