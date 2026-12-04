// The pane's buttons (spec S7 § 6 and § 9). The mod signs nothing and reads no
// key: every order is a call to the module's MCP, which signs with the owner's
// wallet. For a fleet spend (launch, top up, try the vault, approve) the MCP
// first asks the person to confirm in a dialog with a mandatory field (rule
// I15): the mod never answers that dialog and never sends a confirmation of
// its own. With the option `spendVia: chat`, a spend button only fills the
// prompt, and the person sends it: the assistant's call then opens the same
// dialog (the second way of S7 § 10.2).

import { atom, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { FleetDraft, PaneUi } from '../types'
import { callTool, refresh, refreshDetail } from './data'
import type { Context } from './data'
import { ACTIONS, CONFIRM_SENTENCE, INITIAL_UI, clean, parseOrderResult, resultLinks, spendArgs, spendSentence, toolErrorText } from './model'
import type { Spend } from './model'

// The pane's state (`$.state`): validate lists only references declared in a
// const of the file that reads or writes them, so each file declares the ones
// it uses, with the same keys and shape tags (unit/module.spec.ts checks it).
const draftState = atom({ plugin: 'sealcell', key: 'draft' } as const, null, { shape: 'draft-1' })
const uiState = atom({ plugin: 'sealcell', key: 'ui' } as const, INITIAL_UI, { shape: 'ui-1' })

const why = (error: unknown): string => clean(error instanceof Error ? error.message : String(error), 100)

function setNotice($: EngineInterface, notice: PaneUi['notice']): Promise<PaneUi> {
  return update($, uiState, (ui): PaneUi => ({ ...ui, notice }))
}

const PROGRESS: { readonly [A in 'pause' | 'resume' | 'stop']: { doing: string; done: string } } = {
  pause: { doing: 'Pausing…', done: 'Paused' },
  resume: { doing: 'Resuming…', done: 'Resumed' },
  stop: { doing: 'Stopping…', done: 'Stopped' },
}

/**
 * Pause, resume or stop: not spends, so no dialog (S7 § 6). The MCP writes the
 * order on `orders-<agent>` and calls the vault; the pane shows both proofs,
 * then the new state read on chain.
 */
export async function order(
  $: EngineInterface,
  ctx: Context,
  action: 'pause' | 'resume' | 'stop',
  agent: string,
  extra: { [key: string]: unknown } = {},
): Promise<void> {
  const words = PROGRESS[action]
  try {
    await setNotice($, { text: words.doing, links: [], isError: false })
    const answer = await callTool($, ctx, ACTIONS[action].tool, { agent, ...extra })
    if (answer.isError) {
      await setNotice($, { text: `${ACTIONS[action].label} failed: ${toolErrorText(answer.json, answer.text, 100)}`, links: [], isError: true })
    } else {
      const result = parseOrderResult(answer.json, answer.text)
      const proofs = [result.hcs === null ? '' : 'HCS ✓', result.vault === null ? '' : 'vault ✓'].filter(Boolean)
      const links = [result.hcs, result.vault].filter((link): link is string => link !== null)
      const said = proofs.length > 0 ? `${words.done}: ${proofs.join(' · ')}` : `${words.done}${result.message === '' ? '' : `: ${result.message}`}`
      await setNotice($, { text: said, links, isError: false })
    }
  } catch (error) {
    await setNotice($, { text: `${ACTIONS[action].label} failed: ${why(error)}`, links: [], isError: true }).catch(() => undefined)
  }
  await refresh($, ctx)
}

/**
 * A fleet spend (rule I15). Through the MCP, which asks the person to confirm
 * in a dialog with a mandatory field, and refuses if the host cannot show it.
 */
export async function spend($: EngineInterface, ctx: Context, what: Spend): Promise<void> {
  const label = ACTIONS[what.action].label
  try {
    if (ctx.options.spendVia === 'chat') {
      await $.prompt.fill({ text: spendSentence(what), mode: 'replace' })
      await setNotice($, { text: 'Press Enter to send it: a dialog asks you to confirm before anything is signed.', links: [], isError: false })
      return
    }
    await setNotice($, { text: `${label}: confirm in the dialog. ${CONFIRM_SENTENCE}`, links: [], isError: false })
    const answer = await callTool($, ctx, ACTIONS[what.action].tool, spendArgs(what))
    if (answer.isError) {
      await setNotice($, { text: `${label}: ${toolErrorText(answer.json, answer.text, 100) || 'refused'}`, links: [], isError: true })
    } else {
      const result = parseOrderResult(answer.json, answer.text)
      // A top-up's allowance and HBAR transactions too (`vault`, `links`), each through safeLink.
      await setNotice($, { text: `${label}: ${result.message === '' ? 'sent' : result.message}`, links: resultLinks(result), isError: false })
      if (what.action === 'launch') await update($, draftState, () => null)
    }
  } catch (error) {
    await setNotice($, { text: `${label} failed: ${why(error)}`, links: [], isError: true }).catch(() => undefined)
  }
  await refresh($, ctx)
}

// ---------------------------------------------------------------------------
// The pane's own moves: selection, detail, the stop question, the draft card

/** Enter on a row: selects it; on the selected row, opens its detail (S7 § 4.3). */
export async function pressRow($: EngineInterface, ctx: Context, name: string, wasSelected: boolean): Promise<void> {
  if (wasSelected) return openDetail($, ctx, name)
  await update($, uiState, (ui): PaneUi => ({ ...ui, selected: name, confirmStop: null, notice: null }))
}

export async function openDetail($: EngineInterface, ctx: Context, name: string): Promise<void> {
  await update($, uiState, (ui): PaneUi => ({ ...ui, view: 'detail', selected: name, confirmStop: null }))
  await refreshDetail($, ctx, name)
}

export function closeDetail($: EngineInterface): Promise<PaneUi> {
  return update($, uiState, (ui): PaneUi => ({ ...ui, view: 'list', confirmStop: null }))
}

export function toggleStopped($: EngineInterface): Promise<PaneUi> {
  return update($, uiState, (ui): PaneUi => ({ ...ui, isStoppedOpen: !ui.isStoppedOpen }))
}

/** `s`: asks first (S7 § 6), "Also set its allowances to 0?" unchecked. */
export function askStop($: EngineInterface, agent: string): Promise<PaneUi> {
  return update($, uiState, (ui): PaneUi => ({ ...ui, selected: agent, confirmStop: { agent, zeroAllowances: false } }))
}

export function toggleZeroAllowances($: EngineInterface): Promise<PaneUi> {
  return update($, uiState, (ui): PaneUi =>
    ui.confirmStop === null
      ? ui
      : { ...ui, confirmStop: { ...ui.confirmStop, zeroAllowances: !ui.confirmStop.zeroAllowances } },
  )
}

export function cancelStop($: EngineInterface): Promise<PaneUi> {
  return update($, uiState, (ui): PaneUi => ({ ...ui, confirmStop: null }))
}

export async function confirmStop($: EngineInterface, ctx: Context): Promise<void> {
  let asked: PaneUi['confirmStop'] = null
  await update($, uiState, (ui): PaneUi => {
    asked = ui.confirmStop
    return { ...ui, confirmStop: null }
  })
  const question = asked as PaneUi['confirmStop']
  if (question === null) return
  await order($, ctx, 'stop', question.agent, { zeroAllowances: question.zeroAllowances })
}

/** Puts a sentence in the prompt (the example, a template, "edit the draft"). */
export async function fillPrompt($: EngineInterface, said: string): Promise<void> {
  try {
    await $.prompt.fill({ text: said, mode: 'replace' })
  } catch {
    // No prompt box here (a headless host): nothing to fill.
  }
}

export function discardDraft($: EngineInterface): Promise<FleetDraft | null> {
  return update($, draftState, () => null)
}
