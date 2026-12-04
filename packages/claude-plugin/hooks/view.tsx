// Drawing the "Online agents" pane (spec S7 § 4) and the band's line (§ 4.7).
// Screen texts are in English (S7 § 1, rule 6). Every link is a HashScan
// testnet link without `@` (§ 10.4), every number has its freshness, and no
// text shaped like a key is ever drawn: the model filtered it on the way in.

import { atom, read } from 'claude-code'
import type {
  BoxProps,
  ButtonProps,
  ElementConstructor,
  EngineInterface,
  LinkProps,
  RenderElement,
  TextProps,
} from 'claude-code'

import type { AgentDetail, AgentTemplate, DetailView, FleetAgent, FleetDraft, FleetLaunch, FleetSnapshot, FleetView, PaneUi } from '../types'
import {
  askStop,
  cancelStop,
  closeDetail,
  confirmStop,
  discardDraft,
  fillPrompt,
  openDetail,
  order,
  pressRow,
  spend,
  toggleStopped,
  toggleZeroAllowances,
} from './actions'
import { BRAND } from './brand'
import type { Context } from './data'
import { openPane } from './data'
import {
  ACTIONS,
  EXAMPLE_SENTENCE,
  INITIAL_UI,
  NO_AGENT_LABEL,
  STATE_LOOK,
  actionsFor,
  agentLines,
  ago,
  agoMs,
  allowanceText,
  approvalLine,
  approvalState,
  bandLine,
  compactLine,
  draftAiLine,
  draftLine,
  glanceLine,
  groupAgents,
  hashscan,
  headerLine,
  isKnownToken,
  isMachineTemplate,
  launchLine,
  machinePage,
  orderedAgents,
  referenceLine,
  rulesLines,
  shortHash,
  summarize,
  until,
} from './model'
import type { ActionId } from './model'

// The pane's state (`$.state`): validate lists only references declared in a
// const of the file that reads or writes them, so each file declares the ones
// it uses, with the same keys and shape tags (unit/module.spec.ts checks it).
const detailState = atom({ plugin: 'sealcell', key: 'detail' } as const, null, { shape: 'detail-1' })
const draftState = atom({ plugin: 'sealcell', key: 'draft' } as const, null, { shape: 'draft-1' })
const fleetState = atom({ plugin: 'sealcell', key: 'fleet' } as const, null, { shape: 'fleet-1' })
const uiState = atom({ plugin: 'sealcell', key: 'ui' } as const, INITIAL_UI, { shape: 'ui-1' })

/** The elements every surface has (terminal, desktop, vscode, mobile). */
export type El = {
  Box: ElementConstructor<BoxProps>
  Text: ElementConstructor<TextProps>
  Button: ElementConstructor<ButtonProps>
  Link: ElementConstructor<LinkProps>
}

export type Seat = { placement: 'dock' | 'inline' | 'widget' }

/** What every piece draws with. `$` is never put in it: validate follows `$` only as a plain parameter. */
type Draw = { ctx: Context; el: El; now: number }

// ---------------------------------------------------------------------------
// Small pieces

/** A line of text, cut at the pane's edge, and its HashScan link after it. */
function linked(d: Draw, said: string, link: string, look: TextProps = {}): RenderElement {
  const { Box, Text, Link } = d.el
  return (
    <Box flexDirection="row">
      <Text wrap="truncate-end" {...look}>
        {said}
      </Text>
      {link !== '' && <Link href={link}> ↗</Link>}
    </Box>
  )
}

function freshness(d: Draw, view: FleetView, fetchedAt: number): string {
  const updated = view.updatedAt !== '' ? ago(view.updatedAt, d.now) : agoMs(fetchedAt, d.now)
  return `updated ${updated} · source: ${view.source}`
}

function noticeLine(d: Draw, notice: PaneUi['notice']): RenderElement | null {
  if (notice === null) return null
  const { Box, Text, Link } = d.el
  return (
    <Box flexDirection="row" gap={1}>
      <Text color={notice.isError ? 'error' : 'suggestion'} wrap="wrap">
        {notice.text}
      </Text>
      {notice.links.map(link => (
        <Link href={link}>↗</Link>
      ))}
    </Box>
  )
}

// ---------------------------------------------------------------------------
// One agent (S7 § 4.2): 4 lines, the buttons under the selected row only

function actionButtons($: EngineInterface, d: Draw, agent: FleetAgent, ids: readonly ActionId[]): RenderElement {
  const { Box, Button } = d.el
  const run = (id: ActionId): Promise<unknown> => {
    switch (id) {
      case 'pause':
      case 'resume':
        return order($, d.ctx, id, agent.name)
      case 'stop':
        return askStop($, agent.name)
      case 'topup':
        return spend($, d.ctx, { action: 'topup', agent: agent.name })
      case 'testVault':
        return spend($, d.ctx, { action: 'testVault', agent: agent.name })
      default:
        return openDetail($, d.ctx, agent.name)
    }
  }
  return (
    <Box flexDirection="row" gap={1} flexWrap="wrap">
      {ids.map(id => (
        <Button key={`${id}:${agent.name}`} label={ACTIONS[id].label} hotkey={ACTIONS[id].hotkey} plain onPress={() => run(id)} />
      ))}
    </Box>
  )
}

function stopQuestion($: EngineInterface, d: Draw, question: NonNullable<PaneUi['confirmStop']>): RenderElement {
  const { Box, Button, Text } = d.el
  return (
    <Box flexDirection="column">
      <Text color="warning">Stop {question.agent} for good?</Text>
      <Button key="stop-zero" plain hotkey="z" onPress={() => toggleZeroAllowances($)}>
        {question.zeroAllowances ? '[x]' : '[ ]'} Also set its allowances to 0
      </Button>
      <Box flexDirection="row" gap={1}>
        <Button key="stop-confirm" label="Stop for good" hotkey="y" plain onPress={() => confirmStop($, d.ctx)} />
        <Button key="stop-cancel" label="Cancel" hotkey="n" plain onPress={() => cancelStop($)} />
      </Box>
    </Box>
  )
}

function agentRow($: EngineInterface, d: Draw,
  agent: FleetAgent,
  how: { isReadOnly: boolean; isSelected: boolean; ui: PaneUi },
): RenderElement {
  const { Box, Button, Text } = d.el
  const lines = agentLines(agent, d.now)
  const look = STATE_LOOK[agent.state]
  const title = how.isReadOnly ? (
    <Text color={look.color} wrap="truncate-end">
      {lines.title}
    </Text>
  ) : (
    <Button key={`agent:${agent.name}`} plain onPress={() => pressRow($, d.ctx, agent.name, how.isSelected)}>
      <Text color={look.color} wrap="truncate-end">
        {lines.title}
      </Text>
    </Button>
  )
  const question = how.ui.confirmStop
  return (
    <Box flexDirection="column">
      {title}
      <Text dimColor wrap="truncate-end">
        {'  '}
        {lines.budget}
      </Text>
      {linked(d, `  ${lines.last}`, lines.lastLink, agent.lastAction?.isRefusal === true ? { color: 'error' } : {})}
      {lines.next !== '' && (
        <Text dimColor wrap="truncate-end">
          {'  '}
          {lines.next}
        </Text>
      )}
      {!how.isReadOnly && how.isSelected && question === null && actionButtons($, d, agent, actionsFor(agent.state))}
      {!how.isReadOnly && question !== null && question.agent === agent.name && stopQuestion($, d, question)}
    </Box>
  )
}

function launchRow(d: Draw, launch: FleetLaunch): RenderElement {
  return linked(d, launchLine(launch), launch.stepLinks[launch.stepLinks.length - 1] ?? '', { color: STATE_LOOK.starting.color })
}

/** The selected agent: the one chosen, else the first listed, so its keys work at once. */
function selectedName(agents: readonly FleetAgent[], ui: PaneUi): string | null {
  const listed = orderedAgents(agents).filter(agent => agent.state !== 'stopped' || ui.isStoppedOpen)
  if (ui.selected !== null && listed.some(agent => agent.name === ui.selected)) return ui.selected
  return listed[0]?.name ?? null
}

// ---------------------------------------------------------------------------
// The list (dock), its groups, the draft card, the empty state, the footer

function draftCard($: EngineInterface, d: Draw, draft: FleetDraft): RenderElement {
  const { Box, Button, Text } = d.el
  const ai = draftAiLine(draft)
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="suggestion" paddingX={1}>
      <Text wrap="wrap">{draftLine(draft)}</Text>
      {ai !== '' && (
        <Text dimColor wrap="wrap">
          {ai}
        </Text>
      )}
      <Box flexDirection="row" gap={1} flexWrap="wrap">
        <Button key="draft-launch" label="Launch" variant="primary" onPress={() => spend($, d.ctx, { action: 'launch', draftId: draft.draftId })} />
        <Button key="draft-edit" label="Edit in chat" onPress={() => fillPrompt($, `Change the draft ${draft.draftId}: `)} />
        <Button key="draft-discard" label="Discard" onPress={() => discardDraft($)} />
      </Box>
      <Text dimColor wrap="wrap">
        Launch opens a dialog: confirm the total budget there. Nothing is signed before.
      </Text>
    </Box>
  )
}

function hostFooter(d: Draw, agents: readonly FleetAgent[]): RenderElement | null {
  const host = agents.find(agent => agent.host !== null && agent.host.expiresAt !== '')?.host
  if (host === undefined || host === null) return null
  const left = until(host.expiresAt, d.now)
  const said = left === 'now' ? 'Host admission on Hedera expired' : `Host verified on Hedera ✓ · expires ${left}`
  return linked(d, said, host.admissionLink, left === 'now' ? { color: 'warning' } : { dimColor: true })
}

function groupsOf($: EngineInterface, d: Draw, view: FleetView, launches: readonly FleetLaunch[], ui: PaneUi, isReadOnly: boolean): RenderElement[] {
  const { Box, Button, Text } = d.el
  const selected = isReadOnly ? null : selectedName(view.agents, ui)
  const groups = groupAgents(view.agents)
  const drawn: RenderElement[] = []
  const starting = groups.find(group => group.name === 'Starting')
  for (const group of groups) {
    if (group.name === 'Stopped' && !isReadOnly) {
      drawn.push(
        <Box flexDirection="column">
          <Button key="toggle-stopped" plain onPress={() => toggleStopped($)}>
            {ui.isStoppedOpen ? '▾' : '▸'} Stopped ({group.agents.length})
          </Button>
          {ui.isStoppedOpen &&
            group.agents.map(agent => agentRow($, d, agent, { isReadOnly, isSelected: agent.name === selected, ui }))}
        </Box>,
      )
      continue
    }
    drawn.push(
      <Box flexDirection="column">
        <Text weight="bold" {...(group.name === 'To check' ? { color: 'error' } : {})}>
          {group.name} ({group.agents.length + (group.name === 'Starting' ? launches.length : 0)})
        </Text>
        {group.name === 'Starting' && launches.map(launch => launchRow(d, launch))}
        {group.agents.map(agent => agentRow($, d, agent, { isReadOnly, isSelected: agent.name === selected, ui }))}
      </Box>,
    )
  }
  if (starting === undefined && launches.length > 0) {
    const at = groups[0]?.name === 'To check' ? 1 : 0
    drawn.splice(
      at,
      0,
      <Box flexDirection="column">
        <Text weight="bold">Starting ({launches.length})</Text>
        {launches.map(launch => launchRow(d, launch))}
      </Box>,
    )
  }
  return drawn
}

/**
 * One template: pressing it fills its sentence in the prompt. A machine of its own (the data
 * seller) is not launched by `fleet_plan`: no button, its page on our site ("See it") instead.
 */
function templateRow($: EngineInterface, d: Draw, template: AgentTemplate): RenderElement {
  const { Box, Button, Link, Text } = d.el
  if (!isMachineTemplate(template)) {
    return (
      <Button key={`template:${template.name}`} plain onPress={() => fillPrompt($, template.sentence)}>
        {template.name}
        <Text dimColor> · {template.sentence}</Text>
      </Button>
    )
  }
  const page = machinePage(template, d.ctx.options)
  return (
    <Box key={`machine:${template.name}`} flexDirection="row" gap={1}>
      <Text wrap="wrap">
        {template.name}
        <Text dimColor> · a machine that sells to other agents: buy its snapshot, nothing to launch</Text>
      </Text>
      {page !== null && <Link href={page}>See it ↗</Link>}
    </Box>
  )
}

function emptyState($: EngineInterface, d: Draw, snapshot: FleetSnapshot | null): RenderElement {
  const { Box, Button, Text } = d.el
  const templates = snapshot?.templates ?? []
  const demo = snapshot?.demo ?? null
  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="column">
        <Text>No online agent yet.</Text>
        <Text dimColor wrap="wrap">
          Try: "{EXAMPLE_SENTENCE}"
        </Text>
        <Button key="use-example" label="Use this example" onPress={() => fillPrompt($, EXAMPLE_SENTENCE)} />
      </Box>
      {templates.length > 0 && (
        <Box flexDirection="column">
          <Text weight="bold">Agent templates</Text>
          {templates.map(template => templateRow($, d, template))}
        </Box>
      )}
      {demo !== null && demo.agents.length > 0 && snapshot !== null && (
        <Box flexDirection="column">
          <Text weight="bold">Demo fleet (read-only)</Text>
          <Text dimColor wrap="truncate-end">
            {headerLine(summarize(demo.agents))} · {freshness(d, demo, snapshot.fetchedAt)}
          </Text>
          {groupsOf($, d, demo, [], { view: 'list', selected: null, isStoppedOpen: true, confirmStop: null, notice: null }, true)}
        </Box>
      )}
    </Box>
  )
}

function listView($: EngineInterface, d: Draw, snapshot: FleetSnapshot | null, ui: PaneUi, draft: FleetDraft | null): RenderElement {
  const { Box, Text } = d.el
  const own = snapshot?.own ?? null
  const launches = snapshot?.launches ?? []
  const hasFleet = own !== null && (own.agents.length > 0 || launches.length > 0)
  return (
    <Box flexDirection="column" gap={1}>
      {snapshot === null ? (
        <Text dimColor>Reading your online agents…</Text>
      ) : (
        <Box flexDirection="column">
          <Text weight="bold" wrap="truncate-end">
            {hasFleet ? headerLine(summarize(own.agents, launches)) : NO_AGENT_LABEL}
          </Text>
          {own !== null && (
            <Text dimColor wrap="truncate-end">
              {freshness(d, own, snapshot.fetchedAt)}
            </Text>
          )}
          {snapshot.error !== null && (
            <Text color="warning" wrap="wrap">
              {snapshot.error}
            </Text>
          )}
        </Box>
      )}
      {draft !== null && draftCard($, d, draft)}
      {noticeLine(d, ui.notice)}
      {hasFleet ? groupsOf($, d, own, launches, ui, false) : snapshot !== null && emptyState($, d, snapshot)}
      {own !== null && hostFooter(d, own.agents)}
    </Box>
  )
}

// ---------------------------------------------------------------------------
// The pane above the prompt (inline) and the desktop widget (S7 § 4.5)

function inlineView($: EngineInterface, d: Draw, snapshot: FleetSnapshot | null, ui: PaneUi, draft: FleetDraft | null): RenderElement {
  const { Box, Button, Text } = d.el
  const own = snapshot?.own ?? null
  const launches = snapshot?.launches ?? []
  if (snapshot === null || own === null || (own.agents.length === 0 && launches.length === 0)) {
    return listView($, d, snapshot, ui, draft)
  }
  const selected = selectedName(own.agents, ui)
  const listed = orderedAgents(own.agents).filter(agent => agent.state !== 'stopped' || ui.isStoppedOpen)
  const stopped = own.agents.filter(agent => agent.state === 'stopped').length
  return (
    <Box flexDirection="column">
      <Text dimColor wrap="truncate-end">
        {headerLine(summarize(own.agents, launches))} · source: {own.source}
      </Text>
      {draft !== null && draftCard($, d, draft)}
      {noticeLine(d, ui.notice)}
      {launches.map(launch => launchRow(d, launch))}
      {listed.map(agent => (
        <Box flexDirection="column">
          <Button key={`agent:${agent.name}`} plain onPress={() => pressRow($, d.ctx, agent.name, agent.name === selected)}>
            <Text color={STATE_LOOK[agent.state].color} wrap="truncate-end">
              {compactLine(agent, d.now)}
            </Text>
          </Button>
          {agent.name === selected && ui.confirmStop === null && actionButtons($, d, agent, actionsFor(agent.state))}
          {ui.confirmStop !== null && ui.confirmStop.agent === agent.name && stopQuestion($, d, ui.confirmStop)}
        </Box>
      ))}
      {stopped > 0 && (
        <Button key="toggle-stopped" plain onPress={() => toggleStopped($)}>
          {ui.isStoppedOpen ? '▾ Fold' : '▸'} Stopped ({stopped})
        </Button>
      )}
    </Box>
  )
}

/** The widget: a glance, no button, since clicks may not reach it. */
function widgetView(d: Draw, snapshot: FleetSnapshot | null): RenderElement {
  const { Text } = d.el
  const own = snapshot?.own ?? null
  const launches = snapshot?.launches ?? []
  if (own !== null && (own.agents.length > 0 || launches.length > 0)) {
    return <Text wrap="truncate-end">{glanceLine(summarize(own.agents, launches))}</Text>
  }
  const demo = snapshot?.demo ?? null
  if (demo !== null && demo.agents.length > 0) {
    return <Text wrap="truncate-end">Demo fleet: {glanceLine(summarize(demo.agents))}</Text>
  }
  return <Text wrap="truncate-end">{snapshot === null ? 'Reading your online agents…' : 'No online agent yet'}</Text>
}

// ---------------------------------------------------------------------------
// The detail (S7 § 4.3)

function detailBody($: EngineInterface, d: Draw, agent: FleetAgent, view: DetailView | null): RenderElement[] {
  const { Box, Button, Link, Text } = d.el
  const detail: AgentDetail | null = view?.detail ?? null
  const parts: RenderElement[] = []

  const rulesHash = detail?.rulesHash ?? ''
  const policyHash = detail?.policyHash ?? agent.policyHash ?? ''
  if (detail !== null && (detail.rules !== null || rulesHash !== '')) {
    const check =
      rulesHash === '' || policyHash === ''
        ? ''
        : rulesHash.toLowerCase() === policyHash.toLowerCase()
          ? ' ✓ matches policyOf'
          : ' ≠ policyOf'
    parts.push(
      <Box flexDirection="column">
        <Text weight="bold" {...(check.startsWith(' ≠') ? { color: 'warning' } : {})} wrap="truncate-end">
          Rules{rulesHash === '' ? '' : ` · hash ${shortHash(rulesHash)}${check}`}
        </Text>
        {rulesLines(detail.rules).map(line => (
          <Text dimColor wrap="truncate-end">
            {'  '}
            {line}
          </Text>
        ))}
      </Box>,
    )
  }

  // A threshold order's reference and trigger, with the message that set them (born or its first watch).
  if (detail?.reference !== undefined) {
    parts.push(linked(d, referenceLine(detail.reference), detail.reference.link, { dimColor: true }))
  }

  const tokens = agent.budget?.tokens ?? []
  if (tokens.length > 0) {
    parts.push(
      <Box flexDirection="column">
        <Text weight="bold">Allowances left (the network caps them)</Text>
        {tokens.map(token =>
          // A token the product does not know already starts with its id.
          linked(d, `  ${allowanceText(token)}${isKnownToken(token.tokenId) ? ` · ${token.tokenId}` : ''}`, hashscan.token(token.tokenId) ?? ''),
        )}
      </Box>,
    )
  }

  if (detail !== null) {
    parts.push(
      <Box flexDirection="column">
        <Text weight="bold">Journal{detail.journal.length > 0 ? ` (last ${detail.journal.length})` : ''}</Text>
        {detail.journal.length === 0 && <Text dimColor>  no journal line yet</Text>}
        {detail.journal.map(line => (
          <Box flexDirection="column">
            {linked(
              d,
              `  ${ago(line.at, d.now)} · ${line.decision}${line.isTest === true ? ' (test)' : ''}`,
              line.link,
              line.isRefusal === true ? { color: 'error' } : {},
            )}
            {line.reason !== '' && (
              <Text dimColor wrap="wrap">
                {'    '}AI decision{line.aiModel === '' ? '' : ` (${line.aiModel})`}: {line.reason}
              </Text>
            )}
          </Box>
        ))}
      </Box>,
    )
    if (detail.refusals.length > 0) {
      parts.push(
        <Box flexDirection="column">
          <Text weight="bold" color="error">
            Refused by the vault
          </Text>
          {detail.refusals.map(refusal =>
            linked(d, `  ${ago(refusal.at, d.now)} · ${refusal.text}${refusal.isTest === true ? ' (test)' : ''}`, refusal.link, {
              color: 'error',
            }),
          )}
        </Box>,
      )
    }
    // The requests still open first, each with its Approve button; then the last 3 settled ones, no button.
    const open = detail.approvals.filter(approval => approvalState(approval, d.now) === 'pending')
    const settled = detail.approvals.filter(approval => approvalState(approval, d.now) !== 'pending').slice(0, 3)
    if (open.length + settled.length > 0) {
      parts.push(
        <Box flexDirection="column">
          {open.map(approval => (
            <Box flexDirection="row" gap={1} flexWrap="wrap">
              {/* Wrapped, never cut: the route and the minimum output are what the owner approves. */}
              <Text color="warning" wrap="wrap">
                {approvalLine(approval, d.now)}
              </Text>
              <Button
                key={`approve:${approval.id}`}
                label="Approve"
                hotkey="a"
                plain
                onPress={() => spend($, d.ctx, { action: 'approve', agent: agent.name, id: approval.id })}
              />
            </Box>
          ))}
          {settled.map(approval => (
            <Text {...(approvalState(approval, d.now) === 'approved' ? { color: 'success' } : { dimColor: true })} wrap="wrap">
              {approvalLine(approval, d.now)}
            </Text>
          ))}
        </Box>,
      )
    }
    const links: [string, string][] = [
      ['vault', detail.links.vault || (hashscan.contract(agent.vault) ?? '')],
      ['identity', detail.links.identity],
      ['host admission', detail.links.hostAdmission || (agent.host?.admissionLink ?? '')],
      ['orders', detail.links.orders || (hashscan.topic(agent.ordersTopic) ?? '')],
    ]
    parts.push(
      <Box flexDirection="row" gap={1} flexWrap="wrap">
        {links
          .filter(([, link]) => link !== '')
          .map(([label, link]) => (
            <Link href={link}>{label} ↗</Link>
          ))}
      </Box>,
    )
  } else {
    parts.push(<Text dimColor>{view === null ? 'Reading the journal…' : 'The journal could not be read.'}</Text>)
  }
  return parts
}

function detailPane($: EngineInterface, d: Draw, snapshot: FleetSnapshot | null, ui: PaneUi, agent: FleetAgent, view: DetailView | null): RenderElement {
  const { Box, Button, Text } = d.el
  const look = STATE_LOOK[agent.state]
  const isFresh = view !== null && view.agent === agent.name
  const shown = isFresh ? view : null
  const since = agent.stateSince === '' ? '' : ` · since ${ago(agent.stateSince, d.now).replace(' ago', '')}`
  const ids = actionsFor(agent.state).filter(id => id !== 'log')
  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="column">
        <Box flexDirection="row" gap={1}>
          <Button key="back" label="Back" hotkey="b" plain onPress={() => closeDetail($)} />
          <Text color={look.color} weight="bold" wrap="truncate-end">
            {look.icon} {agent.name} · {look.label}
          </Text>
        </Box>
        <Text dimColor wrap="truncate-end">
          {[agent.template, agent.aiModel].filter(part => part !== '').join(' · ')}
          {since}
        </Text>
      </Box>
      {noticeLine(d, ui.notice)}
      {ui.confirmStop !== null && ui.confirmStop.agent === agent.name
        ? stopQuestion($, d, ui.confirmStop)
        : ids.length > 0 && actionButtons($, d, agent, agent.state === 'running' ? [...ids, 'testVault'] : ids)}
      {detailBody($, d, agent, shown)}
      <Text dimColor wrap="truncate-end">
        {shown === null
          ? `source: ${snapshot?.own?.source ?? 'indexer'}`
          : `source: ${shown.source} · updated ${agoMs(shown.fetchedAt, d.now)}`}
      </Text>
      {shown !== null && shown.error !== null && (
        <Text color="warning" wrap="wrap">
          {shown.error}
        </Text>
      )}
    </Box>
  )
}

// ---------------------------------------------------------------------------
// The entry points

export async function drawPane($: EngineInterface, ctx: Context, el: El, seat: Seat): Promise<RenderElement> {
  const snapshot = await read($, fleetState)
  const ui = await read($, uiState)
  const draft = await read($, draftState)
  const now = await $.clock.now()
  const d: Draw = { ctx, el, now }
  if (seat.placement === 'widget') return widgetView(d, snapshot)
  if (ui.view === 'detail' && ui.selected !== null) {
    const agent = (snapshot?.own?.agents ?? []).find(one => one.name === ui.selected)
    if (agent !== undefined) return detailPane($, d, snapshot, ui, agent, await read($, detailState))
  }
  return seat.placement === 'inline' ? inlineView($, d, snapshot, ui, draft) : listView($, d, snapshot, ui, draft)
}

/** The band's line (S7 § 4.7), on every surface; a press opens the pane. */
export async function drawBand($: EngineInterface, el: El): Promise<RenderElement | null> {
  const snapshot = await read($, fleetState)
  if (snapshot === null) return null
  const { Button, Text } = el
  const own = snapshot.own?.agents ?? []
  const summary = summarize(own, snapshot.launches)
  const said =
    summary.agents === 0 && own.length === 0
      ? `No online agent yet · type /${BRAND.name}`
      : bandLine(summary)
  return (
    <Button key="open-pane" plain onPress={() => openPane($)}>
      <Text {...(summary.toCheck > 0 ? { color: 'warning' } : { dimColor: true })} wrap="truncate-end">
        {said}
      </Text>
    </Button>
  )
}
