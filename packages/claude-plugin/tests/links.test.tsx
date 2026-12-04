// The links the pane gained on 4/12: a top-up's transactions (`vault`,
// `links` of fleet_topup, spec S7 § 9), the data seller's page ("See it", a
// machine, not an agent fleet_plan launches) and a threshold order's
// reference in its detail. Every HashScan link goes through the safe-link
// rule; the one site link is built from the pane's own API base and a fixed
// path, never from a URL the API sent.

import { expect, test } from 'claude-code/testing'

import { OWNER, SERVER, THREE, agentUrl, apiTemplates, detail, fleet, fleetList, fleetUrl, orderAgent } from './fixtures'
import { KEY_SHAPED, SURFACES, allLinks, install, json, mountPane, shownText, start } from './harness'

const ALLOWANCE = 'https://hashscan.io/testnet/transaction/0.0.5005-1796464800-000000001'
const HBAR = 'https://hashscan.io/testnet/transaction/0.0.5005-1796464801-000000002'
const SITE = 'https://sealcell.example.org'

test("a top-up's notice draws its allowance and HBAR transactions, each once, HashScan testnet only", async ($, on) => {
  const { clock, calls } = install(on, {
    fleetList: fleetList(THREE),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)) },
    tools: {
      fleet_topup: {
        json: {
          ok: true,
          agent: 'dca-1',
          allowances: [{ tokenId: '0.0.5449', previous: '14.00', current: '16.00', link: ALLOWANCE }],
          hbarSent: '10',
          hbarLink: HBAR,
          vault: ALLOWANCE,
          links: [ALLOWANCE, HBAR, 'https://hashscan.io/mainnet/transaction/1796464801.000000002', 'https://user@hashscan.io/testnet/transaction/1796464801.000000002'],
          message: 'Topped up dca-1: 2 changes signed · allowances ✓ · HBAR ✓',
        },
      },
    },
  })
  await start($, clock)

  for (const surface of SURFACES) {
    const ui = await mountPane($, surface)
    // The selection is the session's: select the row only on the first surface.
    if ((await ui.find({ type: 'Button', key: 'topup:dca-1' })) === undefined) await ui.press({ key: 'agent:dca-1' })
    await ui.press({ key: 'topup:dca-1' })
    expect((await ui.find({ type: 'Text', text: /^Top up/ }))?.text).toBe('Top up: Topped up dca-1: 2 changes signed · allowances ✓ · HBAR ✓')
    // The notice's arrows come first (the rows' own links follow): the two transactions, once each.
    const arrows = (await ui.findAll({ type: 'Link', text: '↗' })).map(link => link.props.href)
    expect(arrows.slice(0, 2)).toEqual([ALLOWANCE, HBAR])
    expect(arrows.filter(link => link === ALLOWANCE || link === HBAR)).toEqual([ALLOWANCE, HBAR])
    for (const link of allLinks(await ui.drawn())) {
      expect(link).toStartWith('https://hashscan.io/testnet/')
      expect(link).not.toContain('@')
    }
    await ui.unmount()
  }
  // One call per press, with the agent only: the MCP's dialog asks for the amounts (I15).
  expect(calls.mcp.filter(call => call.tool === 'fleet_topup')).toEqual(
    SURFACES.map(() => ({ server: SERVER, tool: 'fleet_topup', args: { agent: 'dca-1' } })),
  )
})

test("an older MCP's top-up (no vault, no links) shows its message and its own links", async ($, on) => {
  const { clock } = install(on, {
    fleetList: fleetList(THREE),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)) },
    tools: { fleet_topup: { json: { ok: true, agent: 'dca-1', allowances: [], hbarSent: '10', hbarLink: HBAR, message: 'Topped up dca-1: 1 change signed · HBAR ✓' } } },
  })
  await start($, clock)
  const ui = await mountPane($, 'terminal')
  await ui.press({ key: 'agent:dca-1' })
  await ui.press({ key: 'topup:dca-1' })
  expect((await ui.find({ type: 'Text', text: /^Top up/ }))?.text).toBe('Top up: Topped up dca-1: 1 change signed · HBAR ✓')
  expect((await ui.findAll({ type: 'Link', text: '↗' })).map(link => link.props.href).filter(link => link === HBAR)).toEqual([HBAR])
  await ui.unmount()
})

test('the data seller template: no "Use" button, a "See it" link to our own site\'s page', { options: { apiBaseUrl: SITE } }, async ($, on) => {
  const listed = apiTemplates(['smart-dca-plus', 'data-seller', 'threshold-order']) as { templates: Array<{ [key: string]: unknown }> }
  // Whatever the API says its page is, the pane builds the link itself.
  for (const one of listed.templates) if (one.id === 'data-seller') one.liveAgentUrl = 'https://evil.example/@phish'
  const { clock, calls } = install(on, {
    fleetList: fleetList([]),
    http: {
      [`${SITE}/api/fleet?owner=${OWNER}`]: json(fleet(OWNER, [])),
      [`${SITE}/api/templates`]: json(listed),
    },
  })
  await start($, clock)

  for (const surface of SURFACES) {
    const ui = await mountPane($, surface)
    expect((await ui.findAll({ type: 'Button' })).map(found => found.key)).toEqual(['use-example', 'template:Smart DCA+', 'template:Threshold order'])
    const see = await ui.find({ type: 'Link', text: /See it/ })
    expect(see?.props.href).toBe(`${SITE}/data-seller`)
    // The other links of the empty state stay HashScan testnet; this one is the only site link.
    expect(allLinks(await ui.drawn()).filter(link => !link.startsWith('https://hashscan.io/testnet/'))).toEqual([`${SITE}/data-seller`])
    await ui.unmount()
  }
  // Nothing was planned, launched or filled from the data seller's row.
  expect(calls.fills).toEqual([])
  expect(calls.mcp.filter(call => call.tool !== 'fleet_list')).toEqual([])
})

test("a threshold order's detail shows its reference and trigger, with the message's link", async ($, on) => {
  const order = orderAgent('order-1', 'running')
  const reference = {
    price: '0.05036552',
    triggerPrice: '0.04986186',
    source: 'born',
    at: '2026-12-05T09:00:00Z',
    link: 'https://hashscan.io/testnet/transaction/1796464700.000000003',
  }
  const { clock, world } = install(on, {
    fleetList: fleetList([order]),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, [order])), [agentUrl('order-1')]: json(detail('order-1', { reference })) },
  })
  await start($, clock)

  for (const surface of SURFACES) {
    const ui = await mountPane($, surface)
    await ui.press({ key: 'log:order-1' })
    expect(await ui.find({ type: 'Text', text: 'Reference 0.05036552 USD at its start · buys at 0.04986186 USD or under' })).toBeDefined()
    expect(allLinks(await ui.drawn())).toContain(reference.link)
    await ui.press({ key: 'back' })
    await ui.unmount()
  }

  // Hostile values: the line is dropped, nothing key-shaped or off-HashScan is drawn.
  world.http[agentUrl('order-1')] = json(
    detail('order-1', { reference: { ...reference, price: `0x${'ab'.repeat(32)}`, link: 'https://evil.example/x' } }),
  )
  const ui = await mountPane($, 'desktop')
  await ui.press({ key: 'log:order-1' })
  const tree = await ui.drawn()
  expect(await ui.find({ type: 'Text', text: /^Reference/ })).toBeUndefined()
  expect(shownText(tree).join('\n')).not.toMatch(KEY_SHAPED)
  for (const link of allLinks(tree)) expect(link).toStartWith('https://hashscan.io/testnet/')
  await ui.unmount()
})
