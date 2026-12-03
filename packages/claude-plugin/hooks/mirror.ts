// The fallback when our indexer does not answer (spec S7 § 8 and § 11): the
// public Hedera mirror node, read without a key. Pure functions over its JSON;
// the fetching is in data.ts.
//
// What the mirror node gives here: each agent's last journal message (is it
// alive?), the owner's last order on `orders-<agent>` (paused? stopped?) and
// the agent's HBAR. The vault's own flags and the day's budget are read by the
// indexer only (`eth_call`); in this fallback the pane says so.

import type { AgentJournalLine, AgentState, FleetAgent, FleetAlert, FleetListAgent } from '../types'
import { clean, cleanReason, hashscan, isObject, parseJson, toIso, toNumber } from './model'

export type MirrorMessage = {
  /** `1640084590.665216882`: also the HashScan reference of the message's transaction. */
  consensusTimestamp: string
  sequenceNumber: number
  /** The message, decoded from base64 (UTF-8). */
  text: string
}

/** A topic's newest messages, newest first (the mirror node's REST path). */
export const topicUrl = (base: string, topic: string, limit: number): string =>
  `${base}/api/v1/topics/${topic}/messages?order=desc&limit=${limit}`

/** The mirror node's REST paths for one agent. */
export function mirrorUrls(base: string, agent: FleetListAgent): { journal: string; orders: string; account: string } {
  return {
    journal: topicUrl(base, agent.journalTopic, 20),
    orders: topicUrl(base, agent.ordersTopic, 10),
    account: `${base}/api/v1/accounts/${agent.account}`,
  }
}

export function decodeBase64(value: string): string {
  try {
    const binary = atob(value)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    return new TextDecoder('utf-8').decode(bytes)
  } catch {
    return ''
  }
}

/** `GET /api/v1/topics/<id>/messages`: newest first when asked `order=desc`. */
export function parseTopicMessages(value: unknown): MirrorMessage[] {
  if (!isObject(value) || !Array.isArray(value.messages)) return []
  return value.messages
    .map((one): MirrorMessage | null => {
      if (!isObject(one)) return null
      const consensusTimestamp = typeof one.consensus_timestamp === 'string' ? one.consensus_timestamp : ''
      if (!/^\d+\.\d+$/.test(consensusTimestamp)) return null
      return {
        consensusTimestamp,
        sequenceNumber: toNumber(one.sequence_number) ?? 0,
        text: typeof one.message === 'string' ? decodeBase64(one.message) : '',
      }
    })
    .filter((one): one is MirrorMessage => one !== null)
}

/** `GET /api/v1/accounts/<id>`: the HBAR balance (the mirror node counts tinybars). */
export function parseHbar(value: unknown): number | null {
  if (!isObject(value) || !isObject(value.balance)) return null
  const tinybars = toNumber(value.balance.balance)
  return tinybars === null ? null : tinybars / 1e8
}

export type Order = 'pause' | 'resume' | 'stop' | 'set-rules' | 'test-vault' | 'test-sentinel'

const ORDERS: readonly Order[] = ['pause', 'resume', 'stop', 'set-rules', 'test-vault', 'test-sentinel']

/**
 * The order a message on `orders-<agent>` carries (spec S1 § 5), from its JSON
 * (`type`, `op`, `order` or `action`) or a bare word.
 */
export function orderOf(message: string): Order | null {
  const json = parseJson(message)
  const raw = isObject(json) ? (json.type ?? json.op ?? json.order ?? json.action) : message
  const word = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return ORDERS.find(order => order === word) ?? null
}

/** The owner's newest pause, resume or stop. */
export function lastLifecycleOrder(messages: readonly MirrorMessage[]): 'pause' | 'resume' | 'stop' | null {
  for (const message of messages) {
    const order = orderOf(message.text)
    if (order === 'pause' || order === 'resume' || order === 'stop') return order
  }
  return null
}

/** What a journal message says, as best read: its decision (or text), and its reason. */
export function journalWords(message: string): { decision: string; reason: string } {
  const json = parseJson(message)
  if (isObject(json)) {
    const decision = clean(json.decision ?? json.action ?? json.text ?? json.type, 60)
    return { decision: decision || 'message', reason: cleanReason(json.reason) }
  }
  return { decision: clean(message, 60) || 'message', reason: '' }
}

export type MirrorReads = {
  journal: readonly MirrorMessage[] | null
  orders: readonly MirrorMessage[] | null
  hbar: number | null
}

const LOW_HBAR = 5

/**
 * One agent rebuilt from the mirror node, its state inferred as spec S7 § 5
 * says, as far as public HCS data allows: the owner's last order (stop, pause),
 * then the journal's silence (2 turns), then its HBAR (under 5).
 */
export function mirrorAgent(agent: FleetListAgent, reads: MirrorReads, now: number, turnMs: number): FleetAgent {
  const newest = reads.journal?.[0]
  const lastAt = newest ? toIso(newest.consensusTimestamp) : ''
  const silentFor = newest ? now - Date.parse(lastAt) : null
  const bornFor = agent.bornAt !== '' ? now - Date.parse(agent.bornAt) : null
  const order = reads.orders ? lastLifecycleOrder(reads.orders) : null

  const alerts: FleetAlert[] = []
  let state: AgentState
  if (order === 'stop') state = 'stopped'
  else if (order === 'pause') state = 'paused'
  else if (silentFor === null) {
    state = bornFor !== null && bornFor < 2 * turnMs ? 'starting' : 'offline'
  } else if (silentFor > 2 * turnMs) {
    state = 'offline'
    alerts.push({ kind: 'silent', text: 'no news for 2 turns' })
  } else state = 'running'
  if (reads.hbar !== null && reads.hbar < LOW_HBAR && (state === 'running' || state === 'offline')) {
    alerts.push({ kind: 'low-hbar', text: `${reads.hbar.toFixed(2)} HBAR left` })
    if (state === 'running') state = 'error'
  }

  const words = newest ? journalWords(newest.text) : null
  const link = newest ? hashscan.transaction(newest.consensusTimestamp) : null
  return {
    name: agent.id,
    template: agent.template,
    aiModel: agent.aiModel,
    state,
    stateSince: '',
    account: agent.account,
    vault: agent.vault,
    journalTopic: agent.journalTopic,
    ordersTopic: agent.ordersTopic,
    erc8004AgentId: '',
    host: null,
    budget: null,
    lastAction: words ? { text: words.decision, at: lastAt, link: link ?? '' } : null,
    nextTurn: null,
    alerts,
    ...(order === 'pause' ? { pausedBy: 'owner' as const } : {}),
  }
}

/** The journal lines of the detail, from the mirror node (S7 § 4.3, fallback). */
export function mirrorJournal(messages: readonly MirrorMessage[], aiModel: string): AgentJournalLine[] {
  return messages.slice(0, 20).map(message => {
    const words = journalWords(message.text)
    return {
      at: toIso(message.consensusTimestamp),
      decision: words.decision,
      reason: words.reason,
      aiModel,
      link: hashscan.transaction(message.consensusTimestamp) ?? '',
    }
  })
}
