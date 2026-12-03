// The `sealcell` module's mod (spec S7): the "Online agents" pane beside the
// chat, the band's line above the prompt, the status line for alerts, the
// toasts and notifications, and the `/sealcell` command (`/agents` is taken).
//
// It reads public data only (our indexer, the mirror node, `fleet_list`), and
// signs nothing: its buttons call the module's MCP server, which asks the
// person to confirm any fleet spend (rule I15). No file is read here.

import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { PaneUi } from '../types'

import { PANE_TITLE } from './brand'
import { newContext, openPane, refresh, tick } from './data'
import { INITIAL_UI, commandText, parseDraft, parseJson, readOptions } from './model'
import { drawBand, drawPane } from './view'

// The pane's state (`$.state`): validate lists only references declared in a
// const of the file that reads or writes them, so each file declares the ones
// it uses, with the same keys and shape tags (unit/module.spec.ts checks it).
const draftState = atom({ plugin: 'sealcell', key: 'draft' } as const, null, { shape: 'draft-1' })
const fleetState = atom({ plugin: 'sealcell', key: 'fleet' } as const, null, { shape: 'fleet-1' })
const uiState = atom({ plugin: 'sealcell', key: 'ui' } as const, INITIAL_UI, { shape: 'ui-1' })

/** The module's fleet tools, as the model calls them: `mcp__plugin_sealcell_sealcell__fleet_*`. */
const FLEET_TOOL = /^mcp__(?:plugin_sealcell_)?sealcell__fleet_[a-z_]+$/

const TICK_MS = 15_000

export const register: Register = (on, options) => {
  const ctx = newContext(readOptions(options))

  on('session.start', async ($, e, next) => {
    /** The first read, quiet; then the pane opens by itself if the owner has agents (S7 § 11). */
    const boot = async (): Promise<void> => {
      const snapshot = await refresh($, ctx, true)
      if (snapshot === null || (snapshot.own?.agents.length ?? 0) + snapshot.launches.length === 0) return
      try {
        if ((await $.store.get('autoOpen')) === false) return
        const opened = await openPane($)
        if (!opened.isPlaced) $.ui.toast('Your agents: type /sealcell')
      } catch {
        // Opening by itself is a courtesy.
      }
    }

    try {
      await $.command.register({
        name: 'sealcell',
        description: 'Open the Online agents pane: your agents beside the chat',
      })
    } catch {
      // The band and the toasts still work without the command.
    }
    $.clock.after(0, () => {
      void boot()
    })
    $.clock.every(TICK_MS, () => {
      void tick($, ctx)
    })
    return next(e)
  })

  // `/sealcell` opens the pane, reads the fleet again, and says the keys (S7 § 4.7).
  on('command.run', { command: 'sealcell' }, async ($, e) => {
    const opened = await openPane($)
    try {
      await $.store.set('autoOpen', true)
    } catch {
      // Only the next session's automatic opening depends on it.
    }
    $.clock.after(0, () => {
      void refresh($, ctx)
    })
    const snapshot = await read($, fleetState)
    return {
      text: commandText(snapshot, opened, !e.presentation.isFullscreen),
      isTextDisplayOnly: true,
    }
  })

  // A pane the person closes by hand does not open by itself again until /sealcell.
  on('ui.close', { id: 'online-agents' }, async ($, e, next) => {
    if (e.origin.kind === 'person') {
      try {
        await $.store.set('autoOpen', false)
        await update($, uiState, () => INITIAL_UI)
      } catch {
        // Closing goes on.
      }
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // Watching the model's own calls of the fleet tools: `fleet_plan`'s draft
  // becomes the card in the pane (S7 § 7); after an order, the fleet is read
  // again. The call itself is never changed or held.
  on('tool.call', { tool: FLEET_TOOL }, async ($, e, next) => {
    const ran = await next(e)
    try {
      const tool = e.tool.slice(e.tool.lastIndexOf('__') + 2)
      const isAnswered = ran.deny === undefined && ran.isError !== true
      if (tool === 'fleet_plan' && isAnswered) {
        const draft = parseDraft(parseJson(ran.text ?? ''))
        if (draft !== null) {
          await update($, draftState, () => draft)
          await update($, uiState, (ui): PaneUi => ({ ...ui, view: 'list' }))
          $.clock.after(0, () => {
            void openPane($)
          })
        }
      } else if (tool !== 'fleet_list' && tool !== 'fleet_logs' && tool !== 'fleet_status') {
        if (tool === 'fleet_launch' && isAnswered) await update($, draftState, () => null)
        $.clock.after(0, () => {
          void refresh($, ctx)
        })
      }
    } catch {
      // The pane catches up at the next tick.
    }
    return ran
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: 'online-agents' }, async ($, e) => {
    const el = $.ui.resolve(e)
    const placement = e.props.placement === 'inline' || e.props.placement === 'widget' ? e.props.placement : 'dock'
    return drawPane($, ctx, el, { placement })
  }).catch(($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>{PANE_TITLE}: this view could not be drawn. Type /sealcell to read the fleet again.</Text>
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const band = await drawBand($, $.ui.resolve(e))
    return band ?? next(e)
  }).catch(($, e, next) => next(e))
}
