// Pure logic of the "Online agents" pane: reading untrusted JSON, the 7 states
// and their groups, the band line, amounts and ages, HashScan links, and the
// text filter. No `$` here and nothing imported at run time, so the unit tests
// (unit/*.spec.ts, Vitest) run it as it is.

import type {
  AgentApproval,
  AgentApprovalStatus,
  AgentApprovalSwap,
  AgentDetail,
  AgentJournalLine,
  AgentLinks,
  AgentRefusal,
  AgentState,
  AgentReference,
  AgentTemplate,
  FleetAgent,
  FleetAlert,
  FleetAlertKind,
  FleetBudget,
  FleetDraft,
  FleetHost,
  FleetLastAction,
  FleetLaunch,
  FleetList,
  FleetListAgent,
  FleetResponse,
  FleetSnapshot,
  FleetTokenBudget,
  PaneUi,
} from '../types'

// ---------------------------------------------------------------------------
// Reading untrusted JSON

type JsonObject = { [key: string]: unknown }

export const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const text = (value: unknown): string =>
  typeof value === 'string'
    ? value
    : typeof value === 'number' && Number.isFinite(value)
      ? String(value)
      : ''

export const toNumber = (value: unknown): number | null => {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : Number.NaN
  return Number.isFinite(parsed) ? parsed : null
}

const items = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

const isPresent = <T>(value: T | null | undefined): value is T => value !== null && value !== undefined

/** Parses a JSON text; undefined when it is not JSON. */
export const parseJson = (raw: string): unknown => {
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------------------
// Token names (red team goal 2, S1): the sdk's rule (`packages/sdk/src/tokens.ts`).
// A mod cannot import workspace packages, so the table and the two labels are
// copied here; unit/tokens.spec.ts checks they give the sdk's answers.

/** The tokens the product uses, by id: Circle's USDC, SaucerSwap's test USDC, WHBAR. */
export const KNOWN_TOKEN_SYMBOLS: Readonly<Record<string, string>> = {
  '0.0.429274': 'USDC',
  '0.0.5449': 'USDC',
  '0.0.15058': 'WHBAR',
}

/** The two test USDCs: what "USDC today" adds up. */
export const USDC_TOKEN_IDS: readonly string[] = ['0.0.429274', '0.0.5449']

const knownSymbol = (tokenId: string | null | undefined): string | null =>
  typeof tokenId === 'string' && Object.hasOwn(KNOWN_TOKEN_SYMBOLS, tokenId) ? (KNOWN_TOKEN_SYMBOLS[tokenId] ?? null) : null

/**
 * The label after an amount: the product's symbol of a known token; for any other, the symbol and
 * its id (`UCSD (0.0.7777777)`), or the id alone without a symbol; without an id, the symbol (or
 * `token`) and "(token id not given)".
 */
export function tokenUnit(tokenId: string | null | undefined, symbol: string | null | undefined): string {
  const said = typeof symbol === 'string' ? symbol.trim() : ''
  if (tokenId === null || tokenId === undefined || tokenId === '') return `${said === '' ? 'token' : said} (token id not given)`
  const known = knownSymbol(tokenId)
  if (known !== null) return known
  return said === '' || said === tokenId ? tokenId : `${said} (${tokenId})`
}

/**
 * Amounts in a row the pane cuts at its end (`truncate-end`): `0.30 / 2.00 USDC` for a known token;
 * any other's id in brackets first (`[0.0.7777777] 0.30 / 2.00`), so a cut takes the amounts, never
 * the id (cut at its end, `0.0.54491` would read `0.0.5449`, SaucerSwap's USDC).
 */
export function tokenAmountsInRow(amounts: string, tokenId: string | null | undefined): string {
  if (tokenId === null || tokenId === undefined || tokenId === '') return `[token id not given] ${amounts}`
  const known = knownSymbol(tokenId)
  return known !== null ? `${amounts} ${known}` : `[${tokenId}] ${amounts}`
}

/** A token the product uses (its symbol alone names it). */
export const isKnownToken = (tokenId: string | null | undefined): boolean => knownSymbol(tokenId) !== null

// ---------------------------------------------------------------------------
// Text safety (spec S7 § 10.1 and § 10.3)

export const HIDDEN = '[hidden]'

// Control and invisible format characters, which could hide or reorder text.
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f­؜᠎​-‏‪-‮⁠-⁩﻿]/g
// Anything shaped like a private key: a run of 64 or more hex digits.
const KEY_SHAPED = /(?:0x)?[0-9a-fA-F]{64,}/g
const PRIVATE_WORD = /PRIVATE/g
const PRIVATE_KEY = /private[\s_-]?key/gi
const URL_LIKE = /\b(?:https?|ftp|file|javascript|data):[^\s`'"<>]*/gi
const CODE_LIKE = /`+/g

/**
 * One line of text from the network, safe to draw: no control or invisible
 * characters, nothing shaped like a key, at most `max` characters.
 */
export function clean(value: unknown, max: number): string {
  const line = text(value)
    .replace(INVISIBLE, ' ')
    .replace(KEY_SHAPED, HIDDEN)
    .replace(PRIVATE_WORD, HIDDEN)
    .replace(PRIVATE_KEY, HIDDEN)
    .replace(/\s+/g, ' ')
    .trim()
  return line.length > max ? `${line.slice(0, Math.max(0, max - 1))}…` : line
}

/** An agent's reason, written by an AI: also no link and no code (S7 § 10.3), 200 characters at most. */
export function cleanReason(value: unknown): string {
  return clean(text(value).replace(URL_LIKE, '[link]').replace(CODE_LIKE, "'"), 200)
}

/** A hash shortened for display: `0x12ab…cdef` (a whole 32-byte hash looks like a key). */
export function shortHash(value: string): string {
  const hash = value.trim()
  if (hash.length <= 14) return clean(hash, 14)
  return `${hash.slice(0, 6)}…${hash.slice(-4)}`
}

// ---------------------------------------------------------------------------
// Hedera ids and HashScan links (spec S7 § 10.4): https://hashscan.io/testnet only, never `@`

export const isEntityId = (value: string): boolean => /^\d+\.\d+\.\d+$/.test(value)
const isEvmAddress = (value: string): boolean => /^0x[0-9a-fA-F]{40}$/.test(value)

const HASHSCAN = 'https://hashscan.io/testnet'

/** A transaction's reference without `@`: the dashed id, or a consensus timestamp. */
export function txRef(value: string): string | null {
  const ref = value.trim()
  const withAt = /^(\d+\.\d+\.\d+)@(\d+)\.(\d+)$/.exec(ref)
  if (withAt) return `${withAt[1]}-${withAt[2]}-${withAt[3]}`
  if (/^\d+\.\d+\.\d+-\d+-\d+$/.test(ref)) return ref
  if (/^\d+\.\d+$/.test(ref)) return ref
  if (/^0x[0-9a-fA-F]{64}$/.test(ref)) return ref
  return null
}

export const hashscan = {
  account: (id: string): string | null => (isEntityId(id) ? `${HASHSCAN}/account/${id}` : null),
  topic: (id: string): string | null => (isEntityId(id) ? `${HASHSCAN}/topic/${id}` : null),
  token: (id: string): string | null => (isEntityId(id) ? `${HASHSCAN}/token/${id}` : null),
  contract: (id: string): string | null =>
    isEntityId(id) || isEvmAddress(id) ? `${HASHSCAN}/contract/${id}` : null,
  transaction: (ref: string): string | null => {
    const safe = txRef(ref)
    return safe === null ? null : `${HASHSCAN}/transaction/${safe}`
  },
}

const LINK = /^https:\/\/hashscan\.io\/testnet\/(account|topic|token|contract|transaction)\/([^/?#\s]+)\/?$/

/**
 * A link the pane may draw: a HashScan testnet link, rebuilt from its parts so
 * that no `@` and nothing else survives; a bare transaction reference becomes
 * its link. Anything else is dropped.
 */
export function safeLink(value: unknown): string | null {
  const raw = text(value).trim()
  if (raw === '') return null
  const parts = LINK.exec(raw)
  if (parts === null) return raw.startsWith('http') ? null : hashscan.transaction(raw)
  const kind = parts[1] ?? ''
  let ref = parts[2] ?? ''
  try {
    ref = decodeURIComponent(ref)
  } catch {
    return null
  }
  switch (kind) {
    case 'transaction':
      return hashscan.transaction(ref)
    case 'contract':
      return hashscan.contract(ref)
    case 'account':
      return hashscan.account(ref)
    case 'topic':
      return hashscan.topic(ref)
    default:
      return hashscan.token(ref)
  }
}

const entity = (value: unknown): string => {
  const id = text(value).trim()
  return isEntityId(id) ? id : ''
}

const entityOrAddress = (value: unknown): string => {
  const id = text(value).trim()
  return isEntityId(id) || isEvmAddress(id) ? id : ''
}

// ---------------------------------------------------------------------------
// Time

/**
 * An ISO date from an ISO string, epoch seconds or milliseconds, or a Hedera
 * consensus timestamp (`1640084590.665216882`); '' when unreadable.
 */
export function toIso(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value < 1e12 ? value * 1000 : value).toISOString()
  }
  const raw = text(value).trim()
  if (raw === '') return ''
  if (/^\d+(\.\d+)?$/.test(raw)) return new Date(Number(raw) * 1000).toISOString()
  const parsed = Date.parse(raw)
  return Number.isNaN(parsed) ? '' : new Date(parsed).toISOString()
}

const toMs = (iso: string): number | null => {
  const parsed = iso === '' ? Number.NaN : Date.parse(iso)
  return Number.isNaN(parsed) ? null : parsed
}

function span(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours} h`
  return `${Math.round(hours / 24)} d`
}

/** "8 s ago"; '' when the date is unknown. */
export function ago(iso: string, now: number): string {
  const at = toMs(iso)
  return at === null ? '' : `${span(now - at)} ago`
}

/** Milliseconds since `then`, as "updated 8 s ago". */
export const agoMs = (then: number, now: number): string => `${span(now - then)} ago`

/** "in 12 min", or "now" once due; '' when unknown. */
export function until(iso: string, now: number): string {
  const at = toMs(iso)
  if (at === null) return ''
  return at <= now ? 'now' : `in ${span(at - now)}`
}

// ---------------------------------------------------------------------------
// Amounts

/** Two decimals, as on screen: 0.42. */
export const amount = (value: number): string => (Number.isFinite(value) ? value.toFixed(2) : '?')

// ---------------------------------------------------------------------------
// The API: GET /api/fleet (spec S4 § 2.1)

const STATES: readonly AgentState[] = ['starting', 'running', 'paused', 'stopped', 'error', 'offline']

/** One of the 7 states; an unknown value reads as `error`, so it shows under "To check". */
export function parseState(value: unknown): AgentState {
  const state = text(value).trim().toLowerCase()
  return STATES.find(known => known === state) ?? 'error'
}

const ALERT_KINDS: readonly FleetAlertKind[] = [
  'low-hbar',
  'ai-budget-spent',
  'host-expiring',
  'silent',
  'refusal',
]

function parseAlert(value: unknown): FleetAlert | null {
  if (!isObject(value)) return null
  const raw = text(value.kind).trim().toLowerCase()
  const kind = ALERT_KINDS.find(known => known === raw) ?? 'other'
  const link = safeLink(value.link)
  return {
    kind,
    text: clean(value.text, 80),
    ...(value.at !== undefined ? { at: toIso(value.at) } : {}),
    ...(link !== null ? { link } : {}),
    ...(value.isTest === true ? { isTest: true } : {}),
  }
}

function parseTokenBudget(value: unknown): FleetTokenBudget | null {
  if (!isObject(value)) return null
  return {
    tokenId: entity(value.tokenId),
    // No default: a token without a symbol is named by its id (`tokenUnit`), never as USDC.
    symbol: clean(value.symbol, 10),
    spentToday: toNumber(value.spentToday) ?? 0,
    dailyCap: toNumber(value.dailyCap) ?? 0,
    maxPerOperation: toNumber(value.maxPerOperation) ?? 0,
    // Unknown stays unknown: a missing allowance is never drawn as 0.
    allowanceLeft: toNumber(value.allowanceLeft),
  }
}

/**
 * What is left of one token's allowance, in rows cut at their end: "13.70 USDC", "USDC not read";
 * a token the product does not know by its id first, "[0.0.7777777] 1.00", "[0.0.7777777] not read".
 */
export const allowanceText = (token: FleetTokenBudget): string => {
  const known = knownSymbol(token.tokenId)
  if (token.allowanceLeft === null) return known !== null ? `${known} not read` : tokenAmountsInRow('not read', token.tokenId)
  return tokenAmountsInRow(amount(token.allowanceLeft), token.tokenId)
}

function parseBudget(value: unknown): FleetBudget | null {
  if (!isObject(value)) return null
  return {
    tokens: items(value.tokens).map(parseTokenBudget).filter(isPresent),
    aiSpentToday: toNumber(value.aiSpentToday) ?? 0,
    topUpDailyCap: toNumber(value.topUpDailyCap) ?? 0,
    hbarBalance: toNumber(value.hbarBalance) ?? 0,
  }
}

function parseHost(value: unknown): FleetHost | null {
  if (!isObject(value)) return null
  return {
    account: entity(value.account),
    admittedAt: toIso(value.admittedAt),
    expiresAt: toIso(value.expiresAt),
    admissionLink: safeLink(value.admissionLink) ?? '',
  }
}

function parseLastAction(value: unknown): FleetLastAction | null {
  if (!isObject(value)) return null
  const said = clean(value.text, 60)
  if (said === '') return null
  return {
    text: said,
    at: toIso(value.at),
    link: safeLink(value.link) ?? '',
    ...(value.isRefusal === true ? { isRefusal: true } : {}),
    ...(value.isTest === true ? { isTest: true } : {}),
  }
}

export function parseFleetAgent(value: unknown): FleetAgent | null {
  if (!isObject(value)) return null
  const name = clean(value.name ?? value.id, 40)
  if (name === '') return null
  const policyHash = text(value.policyHash).trim()
  const watching = items(value.watching)
    .map(one => clean(one, 40))
    .filter(one => one !== '')
  const pausedBy = value.pausedBy === 'owner' || value.pausedBy === 'sentinel' ? value.pausedBy : null
  return {
    name,
    template: clean(value.template, 40),
    aiModel: clean(value.aiModel, 40),
    state: parseState(value.state),
    stateSince: toIso(value.stateSince),
    account: entity(value.account),
    vault: entityOrAddress(value.vault),
    journalTopic: entity(value.journalTopic),
    ordersTopic: entity(value.ordersTopic),
    erc8004AgentId: clean(value.erc8004AgentId, 24),
    host: parseHost(value.host),
    budget: parseBudget(value.budget),
    ...(policyHash !== '' ? { policyHash } : {}),
    ...(typeof value.isStopped === 'boolean' ? { isStopped: value.isStopped } : {}),
    lastAction: parseLastAction(value.lastAction),
    nextTurn: value.nextTurn === null || value.nextTurn === undefined ? null : toIso(value.nextTurn) || null,
    alerts: items(value.alerts).map(parseAlert).filter(isPresent),
    ...(pausedBy !== null ? { pausedBy } : {}),
    ...(watching.length > 0 ? { watching } : {}),
  }
}

/** `GET /api/fleet?owner=<0.0.x>`; null when the answer is not a fleet. */
export function parseFleetResponse(value: unknown): FleetResponse | null {
  if (!isObject(value) || !Array.isArray(value.agents)) return null
  return {
    updatedAt: toIso(value.updatedAt),
    source: clean(value.source, 20),
    owner: entity(value.owner),
    agents: value.agents.map(parseFleetAgent).filter(isPresent),
  }
}

// ---------------------------------------------------------------------------
// The MCP: fleet_list (spec S7 § 8.1), fleet_plan (spec S7 § 7), the orders' results

function parseListAgent(value: unknown): FleetListAgent | null {
  if (!isObject(value)) return null
  const id = clean(value.id ?? value.name, 40)
  if (id === '') return null
  return {
    id,
    template: clean(value.template, 40),
    aiModel: clean(value.aiModel, 40),
    account: entity(value.account),
    vault: entityOrAddress(value.vault),
    journalTopic: entity(value.journalTopic),
    ordersTopic: entity(value.ordersTopic),
    rulesHash: text(value.rulesHash).trim(),
    bornAt: toIso(value.bornAt),
  }
}

function parseLaunch(value: unknown): FleetLaunch | null {
  if (!isObject(value)) return null
  const draftId = clean(value.draftId, 40)
  if (draftId === '') return null
  const step = Math.min(7, Math.max(1, Math.round(toNumber(value.step) ?? 1)))
  return {
    draftId,
    step,
    stepLabel: clean(value.stepLabel, 40),
    stepLinks: items(value.stepLinks).map(safeLink).filter(isPresent),
  }
}

/** What `fleet_list` returns; null when the answer is not a list. */
export function parseFleetList(value: unknown): FleetList | null {
  if (!isObject(value) || !Array.isArray(value.agents)) return null
  return {
    owner: entity(value.owner),
    agents: value.agents.map(parseListAgent).filter(isPresent),
    launches: items(value.launches).map(parseLaunch).filter(isPresent),
  }
}

/** The draft `fleet_plan` returns, flat or under `draft`; null without a `draftId`. */
export function parseDraft(value: unknown): FleetDraft | null {
  const draft = isObject(value) && isObject(value.draft) ? value.draft : value
  if (!isObject(draft)) return null
  const draftId = clean(draft.draftId, 40)
  if (draftId === '') return null
  const aiModel = draft.aiModel === null ? null : clean(draft.aiModel, 40)
  return {
    draftId,
    summary: clean(draft.summary, 160),
    template: clean(draft.template, 40),
    maxPerOperation: toNumber(draft.maxPerOperation),
    dailyCap: toNumber(draft.dailyCap),
    days: toNumber(draft.days),
    budgetUsdc: toNumber(draft.budgetUsdc),
    budgetAiUsdc: toNumber(draft.budgetAiUsdc),
    budgetHbar: toNumber(draft.budgetHbar),
    // The host's model (fleet_plan drafts it), or none: said under the card, since the summary does not name it.
    ...(aiModel === null ? { aiModel: null } : aiModel !== '' ? { aiModel } : {}),
  }
}

/** The draft card's second line: the AI model the agent will use, or that it has none; '' when not said. */
export function draftAiLine(draft: FleetDraft): string {
  if (draft.aiModel === undefined) return ''
  return draft.aiModel === null ? 'No AI: it follows its rule alone' : `AI model: ${draft.aiModel}`
}

/** The draft card's line (S7 § 7): "Draft: Smart DCA+ · 0.50/trade · 2.00/day · 7 days · total budget …". */
export function draftLine(draft: FleetDraft): string {
  if (draft.summary !== '') return draft.summary.startsWith('Draft') ? draft.summary : `Draft: ${draft.summary}`
  const parts: string[] = [draft.template || 'Agent']
  if (draft.maxPerOperation !== null) parts.push(`${amount(draft.maxPerOperation)}/trade`)
  if (draft.dailyCap !== null) parts.push(`${amount(draft.dailyCap)}/day`)
  if (draft.days !== null) parts.push(`${draft.days} day${draft.days === 1 ? '' : 's'}`)
  const budget: string[] = []
  if (draft.budgetUsdc !== null) budget.push(`${amount(draft.budgetUsdc)} USDC`)
  if (draft.budgetAiUsdc !== null) budget.push(`${amount(draft.budgetAiUsdc)} USDC AI`)
  if (draft.budgetHbar !== null) budget.push(`${amount(draft.budgetHbar)} HBAR`)
  if (budget.length > 0) parts.push(`total budget ${budget.join(' + ')}`)
  return `Draft: ${parts.join(' · ')}`
}

/**
 * What an order returned (S7 § 9): its two proofs, "HCS ✓ ↗ · vault ✓ ↗", and, for a top-up, every
 * transaction it signed (`links`: the allowances, then the HBAR transfer).
 */
export type OrderResult = { hcs: string | null; vault: string | null; links: string[]; message: string }

/**
 * Why a tool refused, in one line: the MCP answers `{ ok: false, error: { code, message } }` (fleet-tools.md),
 * so its English message, not the JSON; else the text as it came.
 */
export function toolErrorText(value: unknown, fallbackText: string, max: number): string {
  const error = isObject(value) && isObject(value.error) ? value.error : null
  const said = error === null ? '' : clean(error.message, max) || clean(error.code, 40)
  return said !== '' ? said : clean(fallbackText, max)
}

export function parseOrderResult(value: unknown, fallbackText: string): OrderResult {
  const result = isObject(value) ? value : {}
  return {
    hcs: safeLink(result.hcs),
    vault: safeLink(result.vault),
    // `links` (fleet_topup since 4/12), else an older top-up's `allowances[].link` and `hbarLink`.
    links: [
      ...new Set(
        [...items(result.links).slice(0, 4), ...items(result.allowances).slice(0, 4).map(one => (isObject(one) ? one.link : null)), result.hbarLink]
          .map(safeLink)
          .filter(isPresent),
      ),
    ].slice(0, 4),
    message: clean(result.message ?? fallbackText, 120),
  }
}

/** The links a notice draws for a result: its proofs, then the other transactions, each once, 4 at most. */
export function resultLinks(result: OrderResult): string[] {
  return [...new Set([result.hcs, result.vault, ...result.links].filter(isPresent))].slice(0, 4)
}

// ---------------------------------------------------------------------------
// The detail: GET /api/agents/:id (spec S4 § 2.1), and the templates

function parseJournalLine(value: unknown): AgentJournalLine | null {
  if (!isObject(value)) return null
  const decision = clean(value.decision, 60)
  if (decision === '') return null
  return {
    at: toIso(value.at),
    decision,
    reason: cleanReason(value.reason),
    aiModel: clean(value.aiModel, 40),
    link: safeLink(value.link) ?? '',
    ...(value.isRefusal === true ? { isRefusal: true } : {}),
    ...(value.isTest === true ? { isTest: true } : {}),
  }
}

function parseRefusal(value: unknown): AgentRefusal | null {
  if (!isObject(value)) return null
  const said = clean(value.text, 80)
  if (said === '') return null
  return {
    at: toIso(value.at),
    text: said,
    link: safeLink(value.link) ?? '',
    ...(value.isTest === true ? { isTest: true } : {}),
  }
}

const APPROVAL_ACTIONS = ['pay', 'top-up', 'swap'] as const
const APPROVAL_STATUSES: readonly AgentApprovalStatus[] = ['pending', 'approved', 'executed', 'expired']

/** The swap of an approval row; null when any part is missing or not in the expected shape. */
function parseApprovalSwap(value: unknown): AgentApprovalSwap | null {
  if (!isObject(value)) return null
  const venue = text(value.venue).trim()
  const tokenIn = text(value.tokenIn).trim()
  const tokenOut = text(value.tokenOut).trim()
  const symbolOut = clean(value.symbolOut, 12)
  const minimumOut = text(value.minimumOut).trim()
  if ((venue !== 'V2' && venue !== 'V1') || !isEntityId(tokenIn) || !isEntityId(tokenOut) || symbolOut === '') return null
  if (!/^\d{1,30}(?:\.\d{1,18})?$/.test(minimumOut) || !/[1-9]/.test(minimumOut)) return null
  return { venue, tokenIn, tokenOut, symbolOut, minimumOut }
}

function parseApproval(value: unknown): AgentApproval | null {
  if (!isObject(value)) return null
  // The id goes back to `fleet_approve`, into a button key and (by chat) into the prompt: only the
  // vault's request id, digits as in the sdk's ApprovalRowSchema, or nothing.
  const id = text(value.id).trim()
  const asked = toNumber(value.amount)
  if (!/^[0-9]{1,20}$/.test(id) || asked === null) return null
  const action = APPROVAL_ACTIONS.find(known => known === text(value.action).trim())
  const swap = action === 'swap' ? parseApprovalSwap(value.swap) : null
  const said = text(value.status).trim()
  // A status this version does not know is not approvable: read as expired.
  const status = said === '' ? undefined : (APPROVAL_STATUSES.find(known => known === said) ?? 'expired')
  const tokenId = entity(value.tokenId)
  return {
    id,
    amount: asked,
    // No default: the line names the token by `tokenUnit` (its id when the product does not know it).
    symbol: clean(value.symbol, 10),
    ...(tokenId !== '' ? { tokenId } : {}),
    expiresAt: toIso(value.expiresAt),
    ...(status !== undefined ? { status } : {}),
    ...(action !== undefined ? { action } : {}),
    ...(swap !== null ? { swap } : {}),
  }
}

/**
 * Where a request stands now: the indexer's status, with the clock on top (a pending or approved
 * request past its time is expired; an unreadable time never makes a request approvable). A row
 * without status (older API) is pending until it expires.
 */
export function approvalState(approval: AgentApproval, now: number): AgentApprovalStatus {
  const status = approval.status ?? 'pending'
  if (status === 'executed' || status === 'expired') return status
  const at = approval.expiresAt === '' ? Number.NaN : Date.parse(approval.expiresAt)
  return Number.isNaN(at) || at <= now ? 'expired' : status
}

/** Only a pending request gets the Approve button (S7 § 6: it then shows as executed, or expired). */
export const isApprovable = (approval: AgentApproval, now: number): boolean => approvalState(approval, now) === 'pending'

/**
 * The line of a green-light request: for a swap, the one swap the approval binds ("one swap of
 * 1.50 USDC: 0.0.5449 → 0.0.15058 on SaucerSwap V2, at least 29.17 WHBAR out"), as
 * docs/contracts/fleet-api.md says to show it; otherwise the amount. "Approve?" only while it
 * can be approved; then "Approved", "Done" or "Expired".
 */
export function approvalLine(approval: AgentApproval, now: number): string {
  const state = approvalState(approval, now)
  const swap = approval.swap
  // The amount in is the swap's input token when the row has no token id (as on the site).
  const asked = `${amount(approval.amount)} ${tokenUnit(approval.tokenId ?? swap?.tokenIn, approval.symbol)}`
  const what =
    approval.action === 'swap' && swap !== undefined
      ? `one swap of ${asked}: ${swap.tokenIn} → ${swap.tokenOut} on SaucerSwap ${swap.venue}, at least ${swap.minimumOut} ${tokenUnit(swap.tokenOut, swap.symbolOut)} out`
      : approval.action === 'swap'
        ? `one swap of ${asked} (route not read yet${state === 'pending' ? ': the dialog shows it' : ''})`
        : asked
  switch (state) {
    case 'pending':
      return `Approve? ${what} · expires ${until(approval.expiresAt, now)}`
    case 'approved':
      return `Approved: ${what} · usable for ${until(approval.expiresAt, now).replace(/^in /, '')}`
    case 'executed':
      return `Done: ${what}`
    default:
      return `Expired: ${what}`
  }
}

function parseLinks(value: unknown): AgentLinks {
  const links = isObject(value) ? value : {}
  return {
    vault: safeLink(links.vault) ?? '',
    identity: safeLink(links.identity) ?? '',
    hostAdmission: safeLink(links.hostAdmission) ?? '',
    orders: safeLink(links.orders) ?? '',
  }
}

const USD_PRICE = /^\d{1,12}(?:\.\d{1,18})?$/

/** A threshold order's reference: two plain decimal prices and a HashScan link, or nothing. */
export function parseReference(value: unknown): AgentReference | null {
  if (!isObject(value)) return null
  const price = text(value.price).trim()
  const triggerPrice = text(value.triggerPrice).trim()
  const link = safeLink(value.link)
  if (!USD_PRICE.test(price) || !USD_PRICE.test(triggerPrice) || link === null) return null
  return { price, triggerPrice, source: value.source === 'born' ? 'born' : 'watch', link }
}

/** "Reference 0.05036552 USD at its start · buys at 0.04986186 USD or under". */
export function referenceLine(reference: AgentReference): string {
  return `Reference ${reference.price} USD at its start · buys at ${reference.triggerPrice} USD or under`
}

/** `GET /api/agents/:id`; null when the answer is not an agent's detail. */
export function parseAgentDetail(value: unknown): AgentDetail | null {
  if (!isObject(value)) return null
  const name = clean(value.name ?? value.id, 40)
  if (name === '') return null
  const policyHash = text(value.policyHash).trim()
  const reference = parseReference(value.reference)
  return {
    name,
    rules: isObject(value.rules) ? value.rules : null,
    rulesHash: text(value.rulesHash).trim(),
    ...(policyHash !== '' ? { policyHash } : {}),
    ...(reference !== null ? { reference } : {}),
    journal: items(value.journal).map(parseJournalLine).filter(isPresent).slice(0, 20),
    refusals: items(value.refusals).map(parseRefusal).filter(isPresent).slice(0, 20),
    approvals: items(value.approvals).map(parseApproval).filter(isPresent),
    links: parseLinks(value.links),
  }
}

/**
 * The templates that are machines of their own, not agents `fleet_plan` launches (spec S6 § 2 ter):
 * the pane shows them without filling the prompt, with a link to their page on our site.
 */
const MACHINE_TEMPLATE_PAGES: ReadonlyMap<string, string> = new Map([['data-seller', '/data-seller']])

/** The fixed site path of a machine template; a Map, so an id like `constructor` finds nothing inherited. */
const machinePath = (template: AgentTemplate): string | undefined =>
  template.id === undefined ? undefined : MACHINE_TEMPLATE_PAGES.get(template.id)

/** `GET /api/templates`: the agent templates that really run, as a list or under `templates`. */
export function parseTemplates(value: unknown): AgentTemplate[] {
  const list = isObject(value) ? items(value.templates) : items(value)
  return list
    .map(one => {
      if (!isObject(one)) return null
      const id = text(one.id).trim()
      return {
        name: clean(one.name, 40),
        sentence: clean(one.sentence, 160),
        ...(/^[a-z][a-z0-9-]{0,31}$/.test(id) ? { id } : {}),
      }
    })
    .filter((one): one is AgentTemplate => one !== null && one.name !== '' && one.sentence !== '')
    .slice(0, 6)
}

/**
 * The page of a template that is a machine (the data seller): built here from the pane's own API
 * base (the site and `/api` share one origin) and a fixed path, never from a URL the API sent.
 * Null for an agent template, or while the API base is the placeholder that never resolves.
 */
export function machinePage(template: AgentTemplate, options: Pick<Options, 'apiBaseUrl'>): string | null {
  const path = machinePath(template)
  if (path === undefined) return null
  if (options.apiBaseUrl === DEFAULT_API_BASE_URL || options.apiBaseUrl.includes('@')) return null
  return `${options.apiBaseUrl}${path}`
}

/** A machine template (the data seller) never fills the prompt: `fleet_plan` cannot launch it. */
export const isMachineTemplate = (template: AgentTemplate): boolean => machinePath(template) !== undefined

/** The rules JSON as short "key: value" lines (S7 § 4.3), nested keys joined by dots. */
export function rulesLines(rules: { [key: string]: unknown } | null, max = 12): string[] {
  if (rules === null) return []
  const lines: string[] = []
  const walk = (value: unknown, path: string, depth: number): void => {
    if (lines.length >= max) return
    if (isObject(value) && depth < 3) {
      for (const [key, inner] of Object.entries(value)) walk(inner, path === '' ? key : `${path}.${key}`, depth + 1)
      return
    }
    const show = (one: unknown): string => text(one) || JSON.stringify(one) || ''
    const shown = Array.isArray(value) ? value.map(show).join(', ') : show(value)
    lines.push(clean(`${path}: ${shown}`, 60))
  }
  walk(rules, '', 0)
  return lines
}

// ---------------------------------------------------------------------------
// The 7 states and the groups (spec S7 § 4.2 and § 5)

export type StateLook = { label: string; icon: string; color: string }

/** How each state reads on screen. Colors are theme keys, so they follow the person's theme. */
export const STATE_LOOK: { readonly [S in AgentState]: StateLook } = {
  starting: { label: 'Starting', icon: '◌', color: 'suggestion' },
  running: { label: 'Running', icon: '●', color: 'success' },
  paused: { label: 'Paused', icon: '‖', color: 'inactive' },
  stopped: { label: 'Stopped', icon: '■', color: 'subtle' },
  error: { label: 'Error', icon: '✕', color: 'error' },
  offline: { label: 'Offline', icon: '○', color: 'warning' },
}

/** The fleet's own state when the owner has no agent. */
export const NO_AGENT_LABEL = 'No agent'

export type GroupName = 'To check' | 'Starting' | 'Running' | 'Paused' | 'Stopped'

/** "To check" first, then Running, Paused, Stopped (S7 § 4.2); launches in progress just under "To check". */
export const GROUP_ORDER: readonly GroupName[] = ['To check', 'Starting', 'Running', 'Paused', 'Stopped']

/** A refusal the owner did not ask for; the demo refusal is marked as a test. */
export const isUnwantedRefusal = (alert: FleetAlert): boolean => alert.kind === 'refusal' && alert.isTest !== true

/** "To check" gathers Error, Offline and the unwanted refusals (S7 § 5). */
export const isToCheck = (agent: FleetAgent): boolean =>
  agent.state === 'error' || agent.state === 'offline' || agent.alerts.some(isUnwantedRefusal)

export function groupOf(agent: FleetAgent): GroupName {
  if (isToCheck(agent)) return 'To check'
  switch (agent.state) {
    case 'starting':
      return 'Starting'
    case 'paused':
      return 'Paused'
    case 'stopped':
      return 'Stopped'
    default:
      return 'Running'
  }
}

export type AgentGroup = { name: GroupName; agents: FleetAgent[] }

/** The agents by group, in the pane's order, empty groups left out, the API's order kept inside. */
export function groupAgents(agents: readonly FleetAgent[]): AgentGroup[] {
  return GROUP_ORDER.map(name => ({ name, agents: agents.filter(agent => groupOf(agent) === name) })).filter(
    group => group.agents.length > 0,
  )
}

/** The agents in the order the pane lists them. */
export const orderedAgents = (agents: readonly FleetAgent[]): FleetAgent[] =>
  groupAgents(agents).flatMap(group => group.agents)

/** Why an agent is "to check", in a few words: "offline", "in error: low HBAR". */
export function checkReason(agent: FleetAgent): string {
  if (agent.state === 'offline') return 'offline'
  const refusal = agent.alerts.find(isUnwantedRefusal)
  if (agent.state === 'error') {
    const alert = agent.alerts.find(one => one.kind !== 'refusal') ?? agent.alerts[0]
    return alert && alert.text !== '' ? `in error: ${alert.text}` : 'in error'
  }
  return refusal ? `refused: ${refusal.text}` : 'to check'
}

// ---------------------------------------------------------------------------
// The counter: header, band, widget (S7 § 4.1, § 4.5, § 4.7)

export type FleetSummary = { agents: number; spentToday: number; toCheck: number }

/** The USDC spend of one agent today (both test USDCs; any other token is not USDC and not added). */
export const spentToday = (agent: FleetAgent): number =>
  (agent.budget?.tokens ?? []).reduce((sum, token) => (USDC_TOKEN_IDS.includes(token.tokenId) ? sum + token.spentToday : sum), 0)

/**
 * "Online agents" are the agents not stopped, plus the launches in progress;
 * the day's spend counts every agent, a stopped one included.
 */
export function summarize(agents: readonly FleetAgent[], launches: readonly FleetLaunch[] = []): FleetSummary {
  return {
    agents: agents.filter(agent => agent.state !== 'stopped').length + launches.length,
    spentToday: agents.reduce((sum, agent) => sum + spentToday(agent), 0),
    toCheck: agents.filter(isToCheck).length,
  }
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`

/** The band line: "3 online agents · 0.42 USDC today · 1 to check". */
export function bandLine(summary: FleetSummary): string {
  const parts = [plural(summary.agents, 'online agent'), `${amount(summary.spentToday)} USDC today`]
  if (summary.toCheck > 0) parts.push(`${summary.toCheck} to check`)
  return parts.join(' · ')
}

/** The pane's counter (S7 § 4.1): "3 agents · 0.42 USDC today · 1 to check". */
export function headerLine(summary: FleetSummary): string {
  const parts = [plural(summary.agents, 'agent'), `${amount(summary.spentToday)} USDC today`]
  if (summary.toCheck > 0) parts.push(`${summary.toCheck} to check`)
  return parts.join(' · ')
}

/** The widget's glance (S7 § 4.5): "3 agents · 0.42 USDC · 1 to check". */
export function glanceLine(summary: FleetSummary): string {
  const parts = [plural(summary.agents, 'agent'), `${amount(summary.spentToday)} USDC`]
  if (summary.toCheck > 0) parts.push(`${summary.toCheck} to check`)
  return parts.join(' · ')
}

/** The status line, only while an agent is to check (S7 § 4.7): "1 agent offline". */
export function statusLine(agents: readonly FleetAgent[]): string | undefined {
  const toCheck = agents.filter(isToCheck)
  if (toCheck.length === 0) return undefined
  const reasonOf = (agent: FleetAgent): string =>
    agent.state === 'offline' ? 'offline' : agent.state === 'error' ? 'in error' : 'with a refusal'
  const reasons = new Set(toCheck.map(reasonOf))
  const [only] = [...reasons]
  return reasons.size === 1 && only !== undefined
    ? `${plural(toCheck.length, 'agent')} ${only}`
    : `${plural(toCheck.length, 'agent')} to check`
}

// ---------------------------------------------------------------------------
// One agent's lines (S7 § 4.2): 4 lines of 46 columns at most

export type AgentLines = { title: string; budget: string; last: string; lastLink: string; next: string }

export function agentLines(agent: FleetAgent, now: number): AgentLines {
  const look = STATE_LOOK[agent.state]
  const title = [`${look.icon} ${agent.name}`, agent.template, agent.aiModel].filter(part => part !== '').join(' · ')

  const trade = agent.budget?.tokens[0]
  const budget =
    agent.watching !== undefined
      ? `watching ${agent.watching.join(', ')}`
      : trade !== undefined
        ? `${tokenAmountsInRow(`${amount(trade.spentToday)} / ${amount(trade.dailyCap)}`, trade.tokenId)} today · max ${amount(trade.maxPerOperation)} per trade`
        : 'budget: read by the indexer'

  const lastAction = agent.lastAction
  const last =
    lastAction === null
      ? 'no action yet'
      : [lastAction.isTest === true ? `${lastAction.text} (test)` : lastAction.text, ago(lastAction.at, now)]
          .filter(part => part !== '')
          .join(' · ')

  const aiSpend =
    agent.budget !== null && agent.budget.topUpDailyCap > 0
      ? `AI spend ${amount(agent.budget.aiSpentToday)} / ${amount(agent.budget.topUpDailyCap)} USDC`
      : ''
  let state = ''
  switch (agent.state) {
    case 'paused':
      state = agent.pausedBy === 'sentinel' ? 'paused by the Sentinel' : agent.pausedBy === 'owner' ? 'paused by you' : 'paused'
      break
    case 'stopped': {
      const left = (agent.budget?.tokens ?? []).map(allowanceText)
      state = left.length > 0 ? `allowances ${left.join(' · ')}` : 'stopped'
      break
    }
    case 'offline':
      state = lastAction !== null && lastAction.at !== '' ? `no news for ${ago(lastAction.at, now).replace(' ago', '')}` : 'no news'
      break
    case 'error':
      state = checkReason(agent).replace(/^in error: /, '')
      break
    default: {
      const next = agent.nextTurn === null ? '' : until(agent.nextTurn, now)
      state = next === '' ? '' : `next run ${next}`
    }
  }
  const next = [state, aiSpend].filter(part => part !== '').join(' · ')
  return { title, budget, last, lastLink: lastAction?.link ?? '', next }
}

/** One line per agent, for the pane seated above the prompt (S7 § 4.5). */
export function compactLine(agent: FleetAgent, now: number): string {
  const look = STATE_LOOK[agent.state]
  const trade = agent.budget?.tokens[0]
  const parts = [`${look.icon} ${agent.name}`, look.label]
  if (trade !== undefined) parts.push(tokenAmountsInRow(`${amount(trade.spentToday)}/${amount(trade.dailyCap)}`, trade.tokenId))
  if (agent.lastAction !== null && agent.lastAction.at !== '') parts.push(ago(agent.lastAction.at, now))
  return parts.join(' · ')
}

/** A launch in progress (S7 § 7): "Starting 3/7: allowances set". */
export const launchLine = (launch: FleetLaunch): string =>
  `${STATE_LOOK.starting.icon} Starting ${launch.step}/7${launch.stepLabel !== '' ? `: ${launch.stepLabel}` : ''}`

// ---------------------------------------------------------------------------
// Actions (S7 § 6). The mod never signs: each order is a call to the module's MCP.

export type ActionId = 'pause' | 'resume' | 'stop' | 'topup' | 'log' | 'approve' | 'testVault' | 'launch'

export type ActionSpec = {
  label: string
  /** One lowercase letter, as Claude Code wants (S7 § 6). */
  hotkey: string
  /** The MCP tool; `log` opens the detail and calls nothing. */
  tool: string
  /** A fleet spend: the MCP asks for a confirmation with a mandatory field (rule I15). */
  isSpend: boolean
}

export const ACTIONS: { readonly [A in ActionId]: ActionSpec } = {
  pause: { label: 'Pause', hotkey: 'p', tool: 'fleet_pause', isSpend: false },
  resume: { label: 'Resume', hotkey: 'u', tool: 'fleet_resume', isSpend: false },
  stop: { label: 'Stop', hotkey: 's', tool: 'fleet_stop', isSpend: false },
  topup: { label: 'Top up', hotkey: 't', tool: 'fleet_topup', isSpend: true },
  log: { label: 'Log', hotkey: 'l', tool: '', isSpend: false },
  approve: { label: 'Approve', hotkey: 'a', tool: 'fleet_approve', isSpend: true },
  testVault: { label: 'Try the vault', hotkey: 'v', tool: 'fleet_test_vault', isSpend: true },
  launch: { label: 'Launch', hotkey: '', tool: 'fleet_launch', isSpend: true },
}

/** The fleet spends of rule I15: launch, top up, try the vault, approve. */
export const SPEND_TOOLS: readonly string[] = Object.values(ACTIONS)
  .filter(action => action.isSpend)
  .map(action => action.tool)

export type Spend =
  | { action: 'launch'; draftId: string }
  | { action: 'topup'; agent: string }
  | { action: 'testVault'; agent: string }
  | { action: 'approve'; agent: string; id: string }

/** What a spend asks of the MCP: ids only. Amounts and the confirmation are the dialog's. */
export function spendArgs(spend: Spend): { [key: string]: unknown } {
  switch (spend.action) {
    case 'launch':
      return { draftId: spend.draftId }
    case 'approve':
      return { agent: spend.agent, id: spend.id }
    default:
      return { agent: spend.agent }
  }
}

/** The sentence a spend button puts in the prompt when `spendVia` is `chat`. */
export function spendSentence(spend: Spend): string {
  switch (spend.action) {
    case 'launch':
      return `Launch the draft ${spend.draftId} of my online agent.`
    case 'topup':
      return `Top up my online agent ${spend.agent}.`
    case 'testVault':
      return `Try the vault of my online agent ${spend.agent} with a spend over its rules.`
    default:
      return `Approve request ${spend.id} of my online agent ${spend.agent}.`
  }
}

/** The buttons under a selected row, by state (S7 § 5, last column). */
export function actionsFor(state: AgentState): ActionId[] {
  switch (state) {
    case 'running':
      return ['pause', 'stop', 'topup', 'log']
    case 'paused':
      return ['resume', 'stop', 'log']
    case 'stopped':
      return ['log']
    case 'error':
      return ['topup', 'pause', 'stop', 'log']
    case 'offline':
      return ['stop', 'log']
    default:
      return []
  }
}

// ---------------------------------------------------------------------------
// The pane's own state at the start: the list, nothing selected, Stopped folded

export const INITIAL_UI: PaneUi = {
  view: 'list',
  selected: null,
  isStoppedOpen: false,
  confirmStop: null,
  notice: null,
}

// ---------------------------------------------------------------------------
// The module's options (plugin.json `userConfig`)

export type Options = {
  apiBaseUrl: string
  owner: string
  demoOwner: string
  mirrorNodeUrl: string
  turnMinutes: number
  spendVia: 'mcp' | 'chat'
}

/** The site's domain is not chosen yet: this placeholder never resolves (RFC 2606). */
export const DEFAULT_API_BASE_URL = 'https://domain-not-chosen.invalid'
export const DEFAULT_MIRROR_NODE_URL = 'https://testnet.mirrornode.hedera.com'

/** An https base URL without its trailing slash; http only for this machine. */
function baseUrl(value: unknown, fallback: string): string {
  const raw = text(value).trim().replace(/\/+$/, '')
  const isLocal = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(raw)
  return /^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(raw) || isLocal ? raw : fallback
}

export function readOptions(options: { readonly [key: string]: unknown }): Options {
  const turn = toNumber(options.turnMinutes)
  return {
    apiBaseUrl: baseUrl(options.apiBaseUrl, DEFAULT_API_BASE_URL),
    owner: entity(options.owner),
    demoOwner: entity(options.demoOwner),
    mirrorNodeUrl: baseUrl(options.mirrorNodeUrl, DEFAULT_MIRROR_NODE_URL),
    turnMinutes: turn !== null && turn >= 1 && turn <= 1440 ? turn : 60,
    spendVia: options.spendVia === 'chat' ? 'chat' : 'mcp',
  }
}

// ---------------------------------------------------------------------------
// The `/sealcell` command's output (S7 § 4.7): for the person only

export const EXAMPLE_SENTENCE =
  "Launch an agent that buys HBAR every hour when it's cheap, max 2 USDC a day"

export const CONFIRM_SENTENCE =
  'Every fleet spend asks you to confirm in a dialog, and the vault and the network cap the spend anyway.'

export function commandText(
  snapshot: FleetSnapshot | null,
  pane: { isPlaced: boolean; reason: string },
  isTerminalMainScreen: boolean,
): string {
  const agents = snapshot?.own?.agents ?? []
  const launches = snapshot?.launches ?? []
  const lines: string[] = []
  if (snapshot === null) lines.push('Online agents: reading your fleet…')
  else if (agents.length === 0 && launches.length === 0) lines.push('Online agents: no online agent yet.')
  else lines.push(`Online agents: ${bandLine(summarize(agents, launches))}`)
  lines.push('Keys in the pane: Enter selects, l opens the log · p pause · u resume · s stop · t top up · b back')
  lines.push(`Create one from the chat, for example: "${EXAMPLE_SENTENCE}".`)
  lines.push(CONFIRM_SENTENCE)
  if (!pane.isPlaced) lines.push(`The pane waits: ${clean(pane.reason, 120)}`)
  else if (isTerminalMainScreen) lines.push('Run /tui fullscreen once to dock the pane beside the chat.')
  return lines.join('\n')
}
