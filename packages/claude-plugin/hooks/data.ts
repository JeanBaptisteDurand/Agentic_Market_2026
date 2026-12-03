// Reading the fleet (spec S7 § 8): `fleet_list` through the module's MCP
// first, then `GET /api/fleet` from our indexer, and the public mirror node
// when the indexer does not answer. Then the notifications (S7 § 4.7).
//
// The mod reads public data only. It never reads a file, a key or `agents.json`:
// the MCP does, and gives back public fields (rule I15).

import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type {
  AgentDetail,
  DetailView,
  FleetAgent,
  FleetList,
  FleetSnapshot,
  FleetView,
} from '../types'
import { MCP_KEY, MCP_SERVER_DEFAULT, PANE_ID, PANE_TITLE } from './brand'
import { mirrorAgent, mirrorJournal, mirrorUrls, parseHbar, parseTopicMessages, topicUrl } from './mirror'
import {
  INITIAL_UI,
  STATE_LOOK,
  checkReason,
  clean,
  hashscan,
  isToCheck,
  parseAgentDetail,
  parseFleetList,
  parseFleetResponse,
  parseJson,
  parseTemplates,
  statusLine,
} from './model'
import type { Options } from './model'

// The pane's state (`$.state`): validate lists only references declared in a
// const of the file that reads or writes them, so each file declares the ones
// it uses, with the same keys and shape tags (unit/module.spec.ts checks it).
const detailState = atom({ plugin: 'sealcell', key: 'detail' } as const, null, { shape: 'detail-1' })
const fleetState = atom({ plugin: 'sealcell', key: 'fleet' } as const, null, { shape: 'fleet-1' })
const uiState = atom({ plugin: 'sealcell', key: 'ui' } as const, INITIAL_UI, { shape: 'ui-1' })

/** What one load of the module keeps between hooks (lost at a hot reload, rebuilt by the next tick). */
export type Context = {
  options: Options
  /** The module's MCP server as `$.mcp.call` names it, once known. */
  server: string | null
  /** The status line last set, so it is set again only when it changes. */
  status: string | undefined | null
  /** A tick is running: the next one waits for its turn. */
  isBusy: boolean
  /** The reads of the fleet, one after the other, so a change is told once. */
  queue: Promise<void>
}

export const newContext = (options: Options): Context => ({
  options,
  server: null,
  status: null,
  isBusy: false,
  queue: Promise.resolve(),
})

const PANE_EVERY_MS = 15_000
const MIRROR_EVERY_MS = 30_000
const HIDDEN_EVERY_MS = 60_000
const SLACK_MS = 1_000

const why = (error: unknown): string => clean(error instanceof Error ? error.message : String(error), 80)

// ---------------------------------------------------------------------------
// The module's MCP server (`npx sealcell mcp`, declared in plugin.json)

/** The server's name for `$.mcp.call`, asked of the engine by its key in our manifest. */
async function mcpServer($: EngineInterface, ctx: Context): Promise<string | null> {
  if (ctx.server !== null) return ctx.server
  try {
    const connected = await $.mcp.connect(MCP_KEY)
    if (!connected.isConnected) return null
    ctx.server = connected.server
    return ctx.server
  } catch {
    return MCP_SERVER_DEFAULT
  }
}

export type ToolAnswer = { isError: boolean; json: unknown; text: string }

/** Calls one of the module's MCP tools. The MCP signs, and asks the person first for a fleet spend (I15). */
export async function callTool(
  $: EngineInterface,
  ctx: Context,
  tool: string,
  args: { [key: string]: unknown },
): Promise<ToolAnswer> {
  const server = await mcpServer($, ctx)
  if (server === null) throw new Error('the module’s MCP server is not connected')
  const result = await $.mcp.call(server, tool, args)
  const said = result.content
    .map(block => (block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .filter(part => part !== '')
    .join('\n')
  return { isError: result.isError, json: result.structuredContent ?? parseJson(said), text: said }
}

// ---------------------------------------------------------------------------
// HTTP: our indexer and the mirror node, GET only

async function getJson($: EngineInterface, url: string): Promise<unknown> {
  const response = await $.http.fetch(url, { method: 'GET', headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const json = parseJson(response.text)
  if (json === undefined) throw new Error('the answer is not JSON')
  return json
}

export const fleetUrl = (options: Options, owner: string): string =>
  `${options.apiBaseUrl}/api/fleet?owner=${encodeURIComponent(owner)}`

export const agentUrl = (options: Options, name: string, owner: string): string =>
  `${options.apiBaseUrl}/api/agents/${encodeURIComponent(name)}${owner === '' ? '' : `?owner=${encodeURIComponent(owner)}`}`

export const templatesUrl = (options: Options): string => `${options.apiBaseUrl}/api/templates`

async function readIndexer($: EngineInterface, options: Options, owner: string): Promise<FleetView> {
  const fleet = parseFleetResponse(await getJson($, fleetUrl(options, owner)))
  if (fleet === null) throw new Error('the answer is not a fleet')
  return { owner, source: 'indexer', updatedAt: fleet.updatedAt, agents: fleet.agents }
}

/** The fallback: each listed agent rebuilt from the mirror node (S7 § 8, § 11). */
async function readMirror(
  $: EngineInterface,
  options: Options,
  owner: string,
  list: FleetList | null,
  now: number,
): Promise<{ view: FleetView; failed: number }> {
  let failed = 0
  const miss = (): null => {
    failed += 1
    return null
  }
  const turnMs = options.turnMinutes * 60_000
  const agents = await Promise.all(
    (list?.agents ?? []).map(async agent => {
      const urls = mirrorUrls(options.mirrorNodeUrl, agent)
      const [journal, orders, hbar] = await Promise.all([
        agent.journalTopic === '' ? null : getJson($, urls.journal).then(parseTopicMessages, miss),
        agent.ordersTopic === '' ? null : getJson($, urls.orders).then(parseTopicMessages, miss),
        agent.account === '' ? null : getJson($, urls.account).then(parseHbar, miss),
      ])
      return mirrorAgent(agent, { journal, orders, hbar }, now, turnMs)
    }),
  )
  return { view: { owner, source: 'mirror node', updatedAt: new Date(now).toISOString(), agents }, failed }
}

/** An agent `fleet_list` knows and the indexer does not list yet: just launched. */
function withListedAgents(view: FleetView, list: FleetList | null): FleetView {
  const known = new Set(view.agents.map(agent => agent.name))
  const missing: FleetAgent[] = (list?.agents ?? [])
    .filter(agent => !known.has(agent.id))
    .map(agent => ({
      name: agent.id,
      template: agent.template,
      aiModel: agent.aiModel,
      state: 'starting',
      stateSince: agent.bornAt,
      account: agent.account,
      vault: agent.vault,
      journalTopic: agent.journalTopic,
      ordersTopic: agent.ordersTopic,
      erc8004AgentId: '',
      host: null,
      budget: null,
      lastAction: null,
      nextTurn: null,
      alerts: [],
    }))
  return missing.length === 0 ? view : { ...view, agents: [...view.agents, ...missing] }
}

// ---------------------------------------------------------------------------
// One refresh

/**
 * Reads the fleet and stores it for the pane, the band and the command; then
 * tells the person what changed since the last read, unless `isQuiet`. Reads
 * run one after the other. Never rejects: what fails is said in the
 * snapshot's `error`.
 */
export function refresh($: EngineInterface, ctx: Context, isQuiet = false): Promise<FleetSnapshot | null> {
  const run = ctx.queue.then(() => readFleet($, ctx, isQuiet))
  ctx.queue = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

async function readFleet($: EngineInterface, ctx: Context, isQuiet: boolean): Promise<FleetSnapshot | null> {
  try {
    const options = ctx.options
    const now = await $.clock.now()
    const before = await read($, fleetState)
    const errors: string[] = []

    let list: FleetList | null = null
    try {
      const answer = await callTool($, ctx, 'fleet_list', {})
      list = answer.isError ? null : parseFleetList(answer.json)
    } catch {
      list = null
    }

    const owner = list !== null && list.owner !== '' ? list.owner : options.owner
    let own: FleetView | null = null
    if (owner !== '') {
      try {
        own = await readIndexer($, options, owner)
      } catch (error) {
        errors.push(`indexer: ${why(error)}`)
        const mirror = await readMirror($, options, owner, list, now)
        if (mirror.failed > 0) errors.push(`mirror node: ${mirror.failed} reads failed`)
        own = mirror.view
      }
      own = withListedAgents(own, list)
    }

    const launches = list?.launches ?? []
    let demo: FleetView | null = null
    let templates = before?.templates ?? []
    if ((own?.agents.length ?? 0) === 0 && launches.length === 0) {
      templates = await getJson($, templatesUrl(options)).then(parseTemplates, () => templates)
      if (options.demoOwner !== '' && options.demoOwner !== owner) {
        demo = await readIndexer($, options, options.demoOwner).catch((error: unknown) => {
          errors.push(`demo fleet: ${why(error)}`)
          return before?.demo ?? null
        })
      }
    }

    const snapshot: FleetSnapshot = {
      fetchedAt: now,
      hasMcp: list !== null,
      own,
      launches,
      demo,
      templates,
      error: errors.length === 0 ? null : errors.join(' · '),
    }
    await update($, fleetState, () => snapshot)
    if (!isQuiet && before !== null) await announce($, before, snapshot)
    setStatus($, ctx, snapshot)
    return snapshot
  } catch {
    return null
  }
}

/** The open agent's detail (S7 § 4.3): our indexer, else its journal on the mirror node. */
export async function refreshDetail($: EngineInterface, ctx: Context, name: string): Promise<void> {
  try {
    const options = ctx.options
    const now = await $.clock.now()
    const snapshot = await read($, fleetState)
    const agent = (snapshot?.own?.agents ?? []).find(one => one.name === name)
    const owner = snapshot?.own?.owner ?? ''
    let view: DetailView
    try {
      const detail = parseAgentDetail(await getJson($, agentUrl(options, name, owner)))
      if (detail === null) throw new Error('the answer is not an agent')
      view = { agent: name, fetchedAt: now, source: 'indexer', detail, error: null }
    } catch (error) {
      const journal =
        agent === undefined || agent.journalTopic === ''
          ? null
          : await getJson($, topicUrl(options.mirrorNodeUrl, agent.journalTopic, 20)).then(parseTopicMessages, () => null)
      const detail: AgentDetail | null =
        agent === undefined || journal === null
          ? null
          : {
              name,
              rules: null,
              rulesHash: '',
              journal: mirrorJournal(journal, agent.aiModel),
              refusals: [],
              approvals: [],
              links: {
                vault: hashscan.contract(agent.vault) ?? '',
                identity: '',
                hostAdmission: agent.host?.admissionLink ?? '',
                orders: hashscan.topic(agent.ordersTopic) ?? '',
              },
            }
      view = { agent: name, fetchedAt: now, source: 'mirror node', detail, error: `indexer: ${why(error)}` }
    }
    await update($, detailState, () => view)
  } catch {
    // The next tick tries again.
  }
}

// ---------------------------------------------------------------------------
// Telling the person (S7 § 4.7)

function toast($: EngineInterface, said: string): void {
  try {
    $.ui.toast(said)
  } catch {
    // A toast that cannot show is not worth an error.
  }
}

/** A native notification, only when an agent turns "to check"; a toast where there is none (desktop, VS Code). */
async function alertPerson($: EngineInterface, said: string): Promise<void> {
  try {
    const sent = await $.ui.notify(said, { title: PANE_TITLE })
    if (sent.isSent) return
  } catch {
    // Falls back to the toast below.
  }
  toast($, said)
}

/** What changed since the last read: a state, a new action (a trade, a refusal), an agent to check. */
async function announce($: EngineInterface, before: FleetSnapshot, after: FleetSnapshot): Promise<void> {
  const previous = new Map((before.own?.agents ?? []).map(agent => [agent.name, agent]))
  for (const agent of after.own?.agents ?? []) {
    const was = previous.get(agent.name)
    if (was === undefined) {
      if (agent.state === 'running') toast($, `${agent.name} is running`)
      continue
    }
    if (isToCheck(agent) && !isToCheck(was)) await alertPerson($, `${agent.name} ${checkReason(agent)}`)
    else if (was.state === 'starting' && agent.state === 'running') toast($, `${agent.name} is running`)
    else if (was.state !== agent.state) {
      toast($, `${agent.name}: ${STATE_LOOK[was.state].label} → ${STATE_LOOK[agent.state].label}`)
    }
    const action = agent.lastAction
    if (action !== null && action.at !== '' && action.at !== was.lastAction?.at) {
      toast($, `${agent.name}: ${action.text}${action.isTest === true ? ' (test)' : ''}${action.link === '' ? '' : ' ↗'}`)
    }
  }
}

/** The status line carries alerts only (S7 § 4.7): "⚠ sealcell: 1 agent offline". */
function setStatus($: EngineInterface, ctx: Context, snapshot: FleetSnapshot): void {
  const next = statusLine(snapshot.own?.agents ?? [])
  if (next === ctx.status) return
  try {
    $.ui.status(next)
    ctx.status = next
  } catch {
    // Tried again at the next refresh.
  }
}

// ---------------------------------------------------------------------------
// The pane, and the timer

export async function isPaneVisible($: EngineInterface): Promise<boolean> {
  try {
    return (await $.ui.panes()).some(pane => pane.id === PANE_ID && pane.isPlaced && pane.isShown)
  } catch {
    return false
  }
}

/** Opens the pane; answers whether a surface draws it. */
export async function openPane($: EngineInterface): Promise<{ isPlaced: boolean; reason: string }> {
  try {
    const opened = await $.ui.open({ id: PANE_ID, title: PANE_TITLE })
    return opened.isPlaced ? { isPlaced: true, reason: '' } : { isPlaced: false, reason: opened.reason }
  } catch (error) {
    return { isPlaced: false, reason: why(error) }
  }
}

/**
 * Every 15 s: reads the fleet again when it is due, every 15 s while the pane
 * is visible (30 s on the mirror node), every 60 s otherwise (for the band and
 * the toasts); and the open detail every 15 s.
 */
export async function tick($: EngineInterface, ctx: Context): Promise<void> {
  if (ctx.isBusy) return
  ctx.isBusy = true
  try {
    const now = await $.clock.now()
    const isVisible = await isPaneVisible($)
    const snapshot = await read($, fleetState)
    const every = !isVisible
      ? HIDDEN_EVERY_MS
      : snapshot?.own?.source === 'mirror node'
        ? MIRROR_EVERY_MS
        : PANE_EVERY_MS
    if (snapshot === null || now - snapshot.fetchedAt + SLACK_MS >= every) await refresh($, ctx)
    if (isVisible) {
      const ui = await read($, uiState)
      const detail = await read($, detailState)
      const isDue = detail === null || detail.agent !== ui.selected || now - detail.fetchedAt + SLACK_MS >= PANE_EVERY_MS
      if (ui.view === 'detail' && ui.selected !== null && isDue) await refreshDetail($, ctx, ui.selected)
    }
  } catch {
    // The next tick tries again.
  } finally {
    ctx.isBusy = false
  }
}
