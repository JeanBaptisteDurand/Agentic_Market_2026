// The pane's orders (spec S7 § 6 and § 9) and rule I15: the mod signs
// nothing; every order is a call to the module's MCP; a fleet spend carries
// ids only, so the confirmation with its mandatory field is the MCP's dialog.

import { expect, test } from 'claude-code/testing'

import { OWNER, SERVER, SEVEN, THREE, agentUrl, detail, fleet, fleetList, fleetUrl, minutes } from './fixtures'
import { install, json, mountPane, start } from './harness'
import type { Recorded } from './harness'

const PROOFS = { hcs: '0.0.5005@1796464800.000000001', vault: '1796464801.000000002', message: 'done' }
const SPENDS = ['fleet_launch', 'fleet_topup', 'fleet_test_vault', 'fleet_approve']

/** Nothing but the module's MCP and GET reads: no other way to move money. */
function expectOnlyMcp(calls: Recorded): void {
  expect(calls.fetches.every(fetch => fetch.method === 'GET' && fetch.body === undefined)).toBe(true)
  expect(calls.mcp.every(call => call.server === SERVER)).toBe(true)
  for (const call of calls.mcp.filter(one => SPENDS.includes(one.tool))) {
    expect(JSON.stringify(call.args)).not.toMatch(/confirm|accept|budget|amount|approved/i)
  }
}

test('Pause calls fleet_pause with the right agent, then shows both proofs', async ($, on) => {
  const { clock, calls } = install(on, {
    fleetList: fleetList(THREE),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)) },
    tools: { fleet_pause: { json: PROOFS } },
  })
  await start($, clock)

  const ui = await mountPane($, 'terminal')
  await ui.press({ key: 'agent:dca-1' })
  await ui.press({ key: 'pause:dca-1' })
  expect(calls.mcp.filter(call => call.tool === 'fleet_pause')).toEqual([
    { server: SERVER, tool: 'fleet_pause', args: { agent: 'dca-1' } },
  ])
  expect((await ui.find({ type: 'Text', text: /^Paused: / }))?.text).toBe('Paused: HCS ✓ · vault ✓')
  expect((await ui.findAll({ type: 'Link', text: '↗' })).map(link => link.props.href)).toContain(
    'https://hashscan.io/testnet/transaction/0.0.5005-1796464800-000000001',
  )
  // The fleet is read again right after the order, to show the state on chain.
  expect(calls.mcp.filter(call => call.tool === 'fleet_list').length).toBeGreaterThan(1)
  expectOnlyMcp(calls)
  await ui.unmount()
})

test('Resume calls fleet_resume; neither asks a question, since neither spends', async ($, on) => {
  const { clock, calls } = install(on, {
    fleetList: fleetList(SEVEN),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, SEVEN)) },
    tools: { fleet_resume: { json: PROOFS } },
  })
  await start($, clock)

  const ui = await mountPane($, 'desktop')
  await ui.press({ key: 'agent:dca-pause' })
  await ui.press({ key: 'resume:dca-pause' })
  expect(calls.mcp.filter(call => call.tool === 'fleet_resume')).toEqual([
    { server: SERVER, tool: 'fleet_resume', args: { agent: 'dca-pause' } },
  ])
  expectOnlyMcp(calls)
  await ui.unmount()
})

test('Stop asks first, its allowances box unchecked by default', async ($, on) => {
  const { clock, calls } = install(on, {
    fleetList: fleetList(THREE),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)) },
    tools: { fleet_stop: { json: PROOFS } },
  })
  await start($, clock)

  const ui = await mountPane($, 'terminal')
  await ui.press({ key: 'stop:dca-2' })
  expect(await ui.find({ type: 'Text', text: 'Stop dca-2 for good?' })).toBeDefined()
  expect((await ui.find({ type: 'Button', key: 'stop-zero' }))?.text).toBe('[ ] Also set its allowances to 0')
  expect(calls.mcp.filter(call => call.tool === 'fleet_stop')).toEqual([])

  await ui.press({ key: 'stop-cancel' })
  expect(await ui.find({ type: 'Text', text: 'Stop dca-2 for good?' })).toBeUndefined()

  await ui.press({ key: 'stop:dca-2' })
  await ui.press({ key: 'stop-zero' })
  expect((await ui.find({ type: 'Button', key: 'stop-zero' }))?.text).toBe('[x] Also set its allowances to 0')
  await ui.press({ key: 'stop-confirm' })
  expect(calls.mcp.filter(call => call.tool === 'fleet_stop')).toEqual([
    { server: SERVER, tool: 'fleet_stop', args: { agent: 'dca-2', zeroAllowances: true } },
  ])
  expect((await ui.find({ type: 'Text', text: /^Stopped: / }))?.text).toBe('Stopped: HCS ✓ · vault ✓')
  await ui.unmount()
})

test('every fleet spend goes through the MCP, with ids only', async ($, on) => {
  const { clock, calls } = install(on, {
    fleetList: fleetList(THREE),
    http: {
      [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)),
      [agentUrl('dca-1')]: json(
        detail('dca-1', { approvals: [{ id: '7', amount: 3, symbol: 'USDC', tokenId: '0.0.5449', expiresAt: minutes(12) }] }),
      ),
    },
    tools: {
      fleet_topup: { json: { message: 'allowance raised' } },
      fleet_launch: { json: { message: 'launching' } },
      fleet_approve: { json: { message: 'approved' } },
      fleet_test_vault: { json: { message: 'refused by the vault' } },
    },
  })
  // The model's own fleet_plan call: its draft becomes the card (S7 § 7).
  on('tool.call', () => ({
    result: [],
    text: JSON.stringify({ draftId: 'draft-1', template: 'Smart DCA+', maxPerOperation: 0.5, dailyCap: 2, days: 7, budgetUsdc: 14, budgetAiUsdc: 2.8, budgetHbar: 25 }),
  }))
  await start($, clock)
  await $.tool.call({ tool: 'mcp__plugin_sealcell_sealcell__fleet_plan', instruction: 'buy HBAR when cheap' })

  const ui = await mountPane($, 'terminal')
  expect((await ui.find({ type: 'Text', text: /^Draft: / }))?.text).toBe(
    'Draft: Smart DCA+ · 0.50/trade · 2.00/day · 7 days · total budget 14.00 USDC + 2.80 USDC AI + 25.00 HBAR',
  )
  await ui.press({ key: 'draft-launch' })
  await ui.press({ key: 'agent:dca-1' })
  await ui.press({ key: 'topup:dca-1' })
  await ui.press({ key: 'log:dca-1' })
  expect(await ui.find({ type: 'Text', text: /Approve\? 3\.00 USDC · expires in 12 min/ })).toBeDefined()
  await ui.press({ key: 'approve:7' })
  await ui.press({ key: 'testVault:dca-1' })

  expect(calls.mcp.filter(call => SPENDS.includes(call.tool))).toEqual([
    { server: SERVER, tool: 'fleet_launch', args: { draftId: 'draft-1' } },
    { server: SERVER, tool: 'fleet_topup', args: { agent: 'dca-1' } },
    { server: SERVER, tool: 'fleet_approve', args: { agent: 'dca-1', id: '7' } },
    { server: SERVER, tool: 'fleet_test_vault', args: { agent: 'dca-1' } },
  ])
  expect(calls.fills).toEqual([])
  expectOnlyMcp(calls)
  await ui.unmount()
})

test('a spend the dialog refuses signs nothing, says so, and keeps the draft', async ($, on) => {
  const { clock, calls } = install(on, {
    fleetList: fleetList(THREE),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)) },
    tools: { fleet_launch: { json: 'refused: the mandatory field was left empty', isError: true } },
  })
  on('tool.call', () => ({ result: [], text: JSON.stringify({ draftId: 'draft-2', summary: 'Smart DCA+ · 0.50/trade · 2.00/day' }) }))
  await start($, clock)
  await $.tool.call({ tool: 'mcp__plugin_sealcell_sealcell__fleet_plan', instruction: 'buy HBAR' })

  const ui = await mountPane($, 'desktop')
  await ui.press({ key: 'draft-launch' })
  expect((await ui.find({ type: 'Text', text: /^Launch: / }))?.text).toBe('Launch: "refused: the mandatory field was left empty"')
  expect(await ui.find({ type: 'Text', text: 'Draft: Smart DCA+ · 0.50/trade · 2.00/day' })).toBeDefined()
  await ui.press({ key: 'draft-discard' })
  expect(await ui.find({ type: 'Text', text: /^Draft: / })).toBeUndefined()
  expectOnlyMcp(calls)
  await ui.unmount()
})

test('with spendVia "chat", a spend button only fills the prompt; the person sends it', { options: { spendVia: 'chat' } }, async ($, on) => {
  const { clock, calls } = install(on, {
    fleetList: fleetList(THREE),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)) },
  })
  await start($, clock)

  const ui = await mountPane($, 'vscode')
  await ui.press({ key: 'agent:dca-1' })
  await ui.press({ key: 'topup:dca-1' })
  expect(calls.fills).toEqual(['Top up my online agent dca-1.'])
  expect(calls.mcp.filter(call => SPENDS.includes(call.tool))).toEqual([])
  expect(await ui.find({ type: 'Text', text: /a dialog asks you to confirm before anything is signed/ })).toBeDefined()
  await ui.unmount()
})
