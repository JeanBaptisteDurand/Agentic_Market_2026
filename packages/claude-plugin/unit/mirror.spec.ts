import { describe, expect, it } from 'vitest'

import type { FleetListAgent } from '../types'
import {
  decodeBase64,
  journalWords,
  lastLifecycleOrder,
  mirrorAgent,
  mirrorJournal,
  mirrorUrls,
  orderOf,
  parseHbar,
  parseTopicMessages,
} from '../hooks/mirror.ts'
import type { MirrorMessage } from '../hooks/mirror.ts'

const NOW = Date.parse('2026-12-05T10:00:00.000Z')
const HOUR = 3_600_000
const stamp = (msAgo: number): string => `${Math.floor((NOW - msAgo) / 1000)}.000000001`
const message = (msAgo: number, json: unknown): MirrorMessage => ({
  consensusTimestamp: stamp(msAgo),
  sequenceNumber: 1,
  text: typeof json === 'string' ? json : JSON.stringify(json),
})

const LISTED: FleetListAgent = {
  id: 'dca-1',
  template: 'Smart DCA+',
  aiModel: 'DeepSeek V4.1 Flash',
  account: '0.0.6001',
  vault: '0.0.6002',
  journalTopic: '0.0.6003',
  ordersTopic: '0.0.6004',
  rulesHash: '0x12',
  bornAt: new Date(NOW - 48 * HOUR).toISOString(),
}

describe('reading the mirror node', () => {
  it('builds the REST paths of one agent', () => {
    expect(mirrorUrls('https://testnet.mirrornode.hedera.com', LISTED)).toEqual({
      journal: 'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.6003/messages?order=desc&limit=20',
      orders: 'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.6004/messages?order=desc&limit=10',
      account: 'https://testnet.mirrornode.hedera.com/api/v1/accounts/0.0.6001',
    })
  })

  it('decodes topic messages from base64 (UTF-8)', () => {
    const messages = parseTopicMessages({
      messages: [
        { consensus_timestamp: '1796464800.000000001', sequence_number: 3, message: btoa('{"decision":"bought"}') },
        { consensus_timestamp: 'bad', sequence_number: 2, message: btoa('x') },
      ],
    })
    expect(messages).toEqual([{ consensusTimestamp: '1796464800.000000001', sequenceNumber: 3, text: '{"decision":"bought"}' }])
    expect(decodeBase64(btoa(String.fromCharCode(0xc3, 0xa9)))).toBe('é')
    expect(decodeBase64('%%%')).toBe('')
    expect(parseTopicMessages({ nope: true })).toEqual([])
  })

  it('reads the HBAR balance from tinybars', () => {
    expect(parseHbar({ balance: { balance: 2_150_000_000 } })).toBe(21.5)
    expect(parseHbar({})).toBeNull()
  })

  it('reads an order from JSON or a bare word', () => {
    expect(orderOf('{"type":"pause"}')).toBe('pause')
    expect(orderOf('{"op":"stop"}')).toBe('stop')
    expect(orderOf('resume')).toBe('resume')
    expect(orderOf('{"type":"set-rules","rules":{}}')).toBe('set-rules')
    expect(orderOf('hello')).toBeNull()
    expect(lastLifecycleOrder([message(0, { type: 'set-rules' }), message(1, { type: 'pause' }), message(2, { type: 'stop' })])).toBe('pause')
    expect(lastLifecycleOrder([message(0, { type: 'set-rules' })])).toBeNull()
  })

  it('reads a journal message, its reason filtered', () => {
    expect(journalWords('{"decision":"bought 4 HBAR","reason":"cheap, see https://x.example"}')).toEqual({
      decision: 'bought 4 HBAR',
      reason: 'cheap, see [link]',
    })
    expect(journalWords('plain text')).toEqual({ decision: 'plain text', reason: '' })
  })
})

describe('the state an agent is in, from public HCS data (S7 § 5)', () => {
  const turn = HOUR
  const journal = [message(10 * 60_000, { decision: 'bought 4.12 HBAR', reason: 'cheap' })]

  it('is running when its journal spoke within 2 turns', () => {
    const agent = mirrorAgent(LISTED, { journal, orders: [], hbar: 20 }, NOW, turn)
    expect(agent.state).toBe('running')
    expect(agent.lastAction?.text).toBe('bought 4.12 HBAR')
    expect(agent.lastAction?.link).toBe(`https://hashscan.io/testnet/transaction/${stamp(10 * 60_000)}`)
    expect(agent.budget).toBeNull()
  })

  it('is stopped or paused after the owner’s order', () => {
    expect(mirrorAgent(LISTED, { journal, orders: [message(0, { type: 'stop' })], hbar: 20 }, NOW, turn).state).toBe('stopped')
    const paused = mirrorAgent(LISTED, { journal, orders: [message(0, { type: 'pause' })], hbar: 20 }, NOW, turn)
    expect(paused.state).toBe('paused')
    expect(paused.pausedBy).toBe('owner')
    expect(mirrorAgent(LISTED, { journal, orders: [message(0, 'resume'), message(1, 'pause')], hbar: 20 }, NOW, turn).state).toBe('running')
  })

  it('is offline after 2 silent turns, and in error under 5 HBAR', () => {
    const silent = mirrorAgent(LISTED, { journal: [message(3 * HOUR, { decision: 'x' })], orders: [], hbar: 20 }, NOW, turn)
    expect(silent.state).toBe('offline')
    expect(silent.alerts.map(alert => alert.kind)).toEqual(['silent'])
    const poor = mirrorAgent(LISTED, { journal, orders: [], hbar: 3.1 }, NOW, turn)
    expect(poor.state).toBe('error')
    expect(poor.alerts[0]?.text).toBe('3.10 HBAR left')
  })

  it('is starting before its first journal message, offline if that never came', () => {
    const young = { ...LISTED, bornAt: new Date(NOW - 10 * 60_000).toISOString() }
    expect(mirrorAgent(young, { journal: [], orders: [], hbar: 25 }, NOW, turn).state).toBe('starting')
    expect(mirrorAgent(LISTED, { journal: [], orders: [], hbar: 25 }, NOW, turn).state).toBe('offline')
  })

  it('gives the detail’s journal lines with their links', () => {
    const lines = mirrorJournal(journal, 'DeepSeek V4.1 Flash')
    expect(lines).toEqual([
      {
        at: new Date((NOW - 10 * 60_000) - ((NOW - 10 * 60_000) % 1000)).toISOString(),
        decision: 'bought 4.12 HBAR',
        reason: 'cheap',
        aiModel: 'DeepSeek V4.1 Flash',
        link: `https://hashscan.io/testnet/transaction/${stamp(10 * 60_000)}`,
      },
    ])
  })
})
