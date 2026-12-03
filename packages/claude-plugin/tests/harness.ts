// The world beneath the mod in its tests: the module's MCP server, our
// indexer and the mirror node (answered from fixtures), the clock, the store,
// and the engine's toasts, notifications, status line, panes and prompt box,
// each call recorded. Nothing reaches a network.

import { mock } from 'claude-code/testing'
import type { Engine, MockClock } from 'claude-code/testing'
import type { On, RenderElement } from 'claude-code'

import { NOW, SERVER } from './fixtures'

export const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const
export type Surface = (typeof SURFACES)[number]

/** What one HTTP URL answers: JSON, an HTTP status, or a fetch the host refuses. */
export type HttpAnswer = { json: unknown } | { status: number } | 'refused'

export type World = {
  /** What `fleet_list` answers; `down` when the MCP server is not connected. */
  fleetList: unknown
  isMcpDown: boolean
  /** By URL; any other URL answers 404. */
  http: { [url: string]: HttpAnswer }
  /** What each other MCP tool answers. */
  tools: { [tool: string]: { json: unknown; isError?: boolean } }
  isPaneShown: boolean
  /** Whether an opened pane is placed (false: a narrow terminal, for a pane the mod opens by itself). */
  isOpenPlaced: boolean
  notify: 'sent' | 'no-surface'
  /** What the module's store holds at the start (`$.store`, kept across sessions). */
  store: { [key: string]: unknown }
}

export type Recorded = {
  mcp: { server: string; tool: string; args: { [key: string]: unknown } }[]
  fetches: { url: string; method: string; body: unknown }[]
  toasts: string[]
  notifies: string[]
  statuses: (string | undefined)[]
  fills: string[]
  opens: string[]
}

export const json = (value: unknown): HttpAnswer => ({ json: value })

/** Installs the world beneath the plugin; `world` stays editable while the test runs. */
export function install(
  on: On,
  partial: Partial<World> = {},
): { world: World; calls: Recorded; clock: MockClock } {
  const world: World = {
    fleetList: { owner: '', agents: [], launches: [] },
    isMcpDown: false,
    http: {},
    tools: {},
    isPaneShown: true,
    isOpenPlaced: true,
    notify: 'sent',
    store: {},
    ...partial,
  }
  const calls: Recorded = { mcp: [], fetches: [], toasts: [], notifies: [], statuses: [], fills: [], opens: [] }
  const clock = mock.clock(on, { now: NOW })
  mock.store(on, world.store)

  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('mcp.connect', () =>
    world.isMcpDown
      ? { value: { isConnected: false, reason: 'failed', message: 'the server did not start' } }
      : { value: { isConnected: true, server: SERVER } },
  )
  on('mcp.call', (_, e) => {
    calls.mcp.push({ server: e.server, tool: e.tool, args: { ...e.args } })
    if (world.isMcpDown) return { deny: 'not connected' }
    const answer = e.tool === 'fleet_list' ? { json: world.fleetList } : world.tools[e.tool]
    if (answer === undefined) return { value: { content: [{ type: 'text', text: `unknown tool ${e.tool}` }], isError: true } }
    return {
      value: { content: [{ type: 'text', text: JSON.stringify(answer.json) }], isError: answer.isError === true },
    }
  })
  const respond = (status: number, text: string, headers: { [name: string]: string } = {}) => ({
    value: { status, ok: status >= 200 && status < 300, headers, text },
  })
  on('http.fetch', (_, e) => {
    calls.fetches.push({ url: e.url, method: e.init?.method ?? 'GET', body: e.init?.body })
    const answer = world.http[e.url]
    if (answer === 'refused') return { deny: 'the organization refuses web fetches' }
    if (answer === undefined) return respond(404, 'not found')
    if ('status' in answer) return respond(answer.status, 'error')
    return respond(200, JSON.stringify(answer.json), { 'content-type': 'application/json' })
  })
  on('ui.toast', (_, e) => {
    calls.toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.status', (_, e) => {
    calls.statuses.push(e.text)
    return { value: undefined }
  })
  on('ui.notify', (_, e) => {
    calls.notifies.push(e.text)
    return {
      value: world.notify === 'sent' ? { isSent: true, channel: 'kitty' } : { isSent: false, reason: 'no-surface' },
    }
  })
  on('ui.open', (_, e) => {
    calls.opens.push(e.id)
    return world.isOpenPlaced
      ? { value: { isPlaced: true } }
      : { value: { isPlaced: false, reason: 'an unasked pane needs 144 columns; the terminal has 100' } }
  })
  on('ui.panes', () => ({
    value: [
      { id: 'online-agents', title: 'Online agents', isShown: world.isPaneShown, isFocused: false, isPlaced: world.isPaneShown },
    ],
  }))
  on('prompt.fill', (_, e) => {
    calls.fills.push(e.text)
    return { isFilled: true }
  })
  return { world, calls, clock }
}

/** Starts the session and lets the first read of the fleet run. */
export async function start($: Engine, clock: MockClock): Promise<void> {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(0)
}

/** The 15-second timer, once. */
export const nextTick = (clock: MockClock): Promise<void> => clock.advance(15_000)

export function paneProps(placement: 'dock' | 'inline' | 'widget' = 'dock', bodyColumns = 46) {
  return {
    title: 'Online agents',
    isFocused: true,
    bodyColumns,
    placement,
    scroll: { offset: 0, bodyRows: 80 },
    view: {},
  } as const
}

export function mountPane($: Engine, surface: Surface, placement: 'dock' | 'inline' | 'widget' = 'dock') {
  return $.ui.mount({
    plugin: 'sealcell',
    surface,
    component: 'Pane',
    requestId: 'online-agents',
    props: paneProps(placement),
  })
}

export function mountBand($: Engine, surface: Surface) {
  return $.ui.mount({
    plugin: 'sealcell',
    surface,
    component: 'AbovePrompt',
    props: {
      hasSurvey: false,
      isCollapsed: false,
      isWorking: false,
      maxRows: 6,
      bodyColumns: 100,
      scroll: { offset: 0, bodyRows: 6 },
      view: {},
    },
  })
}

/** Every text a tree shows on screen: its strings and its labels, depth first (not hrefs or keys). */
export function shownText(tree: unknown): string[] {
  const out: string[] = []
  const walk = (node: unknown): void => {
    if (typeof node === 'string') {
      out.push(node)
      return
    }
    if (Array.isArray(node)) {
      node.forEach(walk)
      return
    }
    if (typeof node !== 'object' || node === null) return
    const element = node as { props?: { label?: unknown }; children?: unknown }
    if (typeof element.props?.label === 'string') out.push(element.props.label)
    walk(element.children)
  }
  walk(tree)
  return out
}

/** Every `Link` of a tree, by its `href`. */
export function allLinks(tree: RenderElement): string[] {
  const out: string[] = []
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk)
      return
    }
    if (typeof node !== 'object' || node === null) return
    const element = node as { type?: unknown; props?: { href?: unknown }; children?: unknown }
    if (element.type === 'Link' && typeof element.props?.href === 'string') out.push(element.props.href)
    walk(element.children)
  }
  walk(tree)
  return out
}

/** Text shaped like a key: 64 hex digits in a row, or the word PRIVATE (spec S7 § 13). */
export const KEY_SHAPED = /[0-9a-fA-F]{64}|PRIVATE/
