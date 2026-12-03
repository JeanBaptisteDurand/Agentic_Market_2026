// The `/sealcell` command (spec S7 § 4.7): it opens the pane, reads the fleet
// again, and lists the actions, as text for the person alone.

import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { OWNER, THREE, fleet, fleetList, fleetUrl } from './fixtures'
import { install, json, start } from './harness'

const run = ($: Engine, isFullscreen: boolean) =>
  $.command.run({
    command: 'sealcell',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen, columns: isFullscreen ? 200 : 100 },
  })

test('/sealcell opens the pane and lists the actions, for the person only', async ($, on) => {
  const { clock, calls } = install(on, {
    fleetList: fleetList(THREE),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)) },
  })
  await start($, clock)
  calls.opens.length = 0

  const out = await run($, true)
  expect(calls.opens).toEqual(['online-agents'])
  expect(out.isTextDisplayOnly).toBe(true)
  expect(out.text).toBe(
    [
      'Online agents: 3 online agents · 0.42 USDC today · 1 to check',
      'Keys in the pane: Enter selects, l opens the log · p pause · u resume · s stop · t top up · b back',
      `Create one from the chat, for example: "Launch an agent that buys HBAR every hour when it's cheap, max 2 USDC a day".`,
      'Every fleet spend asks you to confirm in a dialog, and the vault and the network cap the spend anyway.',
    ].join('\n'),
  )
  expect(out.text).not.toMatch(/only a human/i)
})

test('/sealcell reads the fleet again, and suggests /tui fullscreen on the main screen', async ($, on) => {
  const { clock, calls } = install(on, {
    fleetList: fleetList(THREE),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)) },
  })
  await start($, clock)
  const reads = (): number => calls.mcp.filter(call => call.tool === 'fleet_list').length
  const before = reads()

  const out = await run($, false)
  await clock.advance(0)
  expect(reads()).toBe(before + 1)
  expect(out.text).toContain('Run /tui fullscreen once to dock the pane beside the chat.')
})

test('a pane closed by hand does not open by itself at the next start, until /sealcell', async ($, on) => {
  // What the module's `ui.close` hook stores when the person closes the pane.
  const { clock, calls } = install(on, {
    fleetList: fleetList(THREE),
    http: { [fleetUrl(OWNER)]: json(fleet(OWNER, THREE)) },
    store: { autoOpen: false },
  })
  await start($, clock)
  expect(calls.opens).toEqual([])

  await run($, true)
  expect(calls.opens).toEqual(['online-agents'])
  await start($, clock)
  expect(calls.opens).toEqual(['online-agents', 'online-agents'])
})
