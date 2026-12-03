// When our indexer does not answer (spec S7 § 8 and § 11): the public mirror
// node, read directly, and the pane says "source: mirror node".

import { expect, test } from 'claude-code/testing'

import {
  OWNER,
  THREE,
  account,
  accountUrl,
  apiAgent,
  fleet,
  fleetList,
  fleetUrl,
  journalUrl,
  minutes,
  ordersUrl,
  topicMessages,
} from './fixtures'
import { SURFACES, install, json, mountPane, start } from './harness'
import type { HttpAnswer } from './harness'

const AGENTS = [
  apiAgent('dca-1', 'running', { account: '0.0.7001', journalTopic: '0.0.7003', ordersTopic: '0.0.7004' }),
  apiAgent('dca-2', 'running', { account: '0.0.8001', journalTopic: '0.0.8003', ordersTopic: '0.0.8004' }),
]

function mirror(indexer: HttpAnswer): { [url: string]: HttpAnswer } {
  return {
    [fleetUrl(OWNER)]: indexer,
    [journalUrl('0.0.7003')]: json(topicMessages([{ at: minutes(-10), json: { decision: 'bought 4.12 HBAR', reason: 'cheap' } }])),
    [ordersUrl('0.0.7004')]: json(topicMessages([{ at: minutes(-2000), json: { type: 'set-rules' } }])),
    [accountUrl('0.0.7001')]: json(account(21.5)),
    [journalUrl('0.0.8003')]: json(topicMessages([{ at: minutes(-12), json: { decision: 'skipped: price above average' } }])),
    [ordersUrl('0.0.8004')]: json(
      topicMessages([
        { at: minutes(-5), json: { type: 'pause' } },
        { at: minutes(-2000), json: { type: 'set-rules' } },
      ]),
    ),
    [accountUrl('0.0.8001')]: json(account(19)),
  }
}

test('an indexer error falls back to the mirror node, and the pane says so', async ($, on) => {
  const { clock, calls } = install(on, { fleetList: fleetList(AGENTS), http: mirror({ status: 500 }) })
  await start($, clock)

  for (const surface of SURFACES) {
    const ui = await mountPane($, surface)
    expect(await ui.find({ type: 'Text', text: /source: mirror node/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /indexer: HTTP 500/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /bought 4\.12 HBAR · 10 min ago/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /budget: read by the indexer/ })).toBeDefined()
    const headers = (await ui.findAll({ type: 'Text', text: /^(Running|Paused) \(\d\)$/ })).map(found => found.text)
    expect(headers).toEqual(['Running (1)', 'Paused (1)'])
    expect(await ui.find({ type: 'Text', text: /dca-2 ·/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /paused by you/ })).toBeDefined()
    await ui.unmount()
  }
  const read = calls.fetches.map(fetch => fetch.url)
  expect(read).toContain(journalUrl('0.0.7003'))
  expect(read).toContain(ordersUrl('0.0.8004'))
  expect(read).toContain(accountUrl('0.0.8001'))
  expect(calls.fetches.every(fetch => fetch.method === 'GET' && fetch.body === undefined)).toBe(true)
})

test('a fetch the host refuses falls back the same way', async ($, on) => {
  const { clock } = install(on, { fleetList: fleetList(AGENTS), http: mirror('refused') })
  await start($, clock)

  const ui = await mountPane($, 'terminal')
  expect(await ui.find({ type: 'Text', text: /source: mirror node/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^indexer: / })).toBeDefined()
  await ui.unmount()
})

test('reads every 15 s while visible, 30 s on the mirror node, 60 s when hidden; back to the indexer when it answers', async ($, on) => {
  const { clock, calls, world } = install(on, { fleetList: fleetList(AGENTS), http: mirror({ status: 503 }) })
  const indexerReads = (): number => calls.fetches.filter(fetch => fetch.url === fleetUrl(OWNER)).length
  await start($, clock)
  expect(indexerReads()).toBe(1)

  await clock.advance(15_000)
  expect(indexerReads()).toBe(1)
  await clock.advance(15_000)
  expect(indexerReads()).toBe(2)

  world.http[fleetUrl(OWNER)] = json(fleet(OWNER, THREE))
  await clock.advance(30_000)
  expect(indexerReads()).toBe(3)
  const ui = await mountPane($, 'desktop')
  expect(await ui.find({ type: 'Text', text: /source: indexer/ })).toBeDefined()
  await ui.unmount()

  await clock.advance(15_000)
  expect(indexerReads()).toBe(4)

  world.isPaneShown = false
  await clock.advance(45_000)
  expect(indexerReads()).toBe(4)
  await clock.advance(15_000)
  expect(indexerReads()).toBe(5)
})
