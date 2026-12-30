import type { EmailRoutingLog } from '../types'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import dayjs from 'dayjs'
import timezone from 'dayjs/plugin/timezone.js'
import utc from 'dayjs/plugin/utc.js'
import { filterEmailFailures, getUtcDateRange } from './monitor.ts'

dayjs.extend(utc)
dayjs.extend(timezone)

function createLog(overrides: Partial<EmailRoutingLog> = {}): EmailRoutingLog {
  return {
    action: 'forward',
    arc: 'none',
    datetime: '2026-12-28T01:23:29Z',
    dkim: 'pass',
    dmarc: 'pass',
    errorDetail: '',
    eventType: 'incoming',
    from: 'sender@example.com',
    isNDR: 0,
    isSpam: 0,
    messageId: '<msg-1@example.com>',
    ruleMatched: 'rule-1',
    sampleInterval: 1,
    sessionId: 'session-1',
    spamScore: 0,
    spamThreshold: 5,
    spf: 'pass',
    status: 'delivered',
    subject: 'Test email',
    to: 'muxiu1997@muxiu1997.com',
    ...overrides,
  }
}

describe('getUtcDateRange', () => {
  it('computes full 24h UTC range for Asia/Shanghai without dropping the last second', () => {
    const yesterday = dayjs('2026-12-29T02:30:00Z').tz('Asia/Shanghai').subtract(1, 'day')
    assert.deepEqual(getUtcDateRange(yesterday, 'Asia/Shanghai'), {
      dateStr: '2026-12-28',
      datetimeStart: '2026-12-27T16:00:00Z',
      datetimeEnd: '2026-12-28T16:00:00Z',
    })
  })

  it('handles DST spring-forward and fall-back boundaries cleanly', () => {
    const springDay = dayjs('2026-03-09T10:00:00Z').tz('America/New_York').subtract(1, 'day')
    assert.deepEqual(getUtcDateRange(springDay, 'America/New_York'), {
      dateStr: '2026-03-08',
      datetimeStart: '2026-03-08T05:00:00Z',
      datetimeEnd: '2026-03-09T04:00:00Z',
    })

    const fallDay = dayjs('2026-11-02T10:00:00Z').tz('America/New_York').subtract(1, 'day')
    assert.deepEqual(getUtcDateRange(fallDay, 'America/New_York'), {
      dateStr: '2026-11-01',
      datetimeStart: '2026-11-01T04:00:00Z',
      datetimeEnd: '2026-11-02T05:00:00Z',
    })
  })
})

describe('filterEmailFailures', () => {
  it('ignores cleanly delivered emails and clean worker drops', () => {
    const logs = [
      createLog({ sessionId: 's1', status: 'delivered' }),
      createLog({ sessionId: 's2', action: 'worker', status: 'dropped', errorDetail: '' }),
    ]

    const result = filterEmailFailures(logs)
    assert.equal(result.failures.length, 0)
    assert.equal(result.recoveredCount, 0)
  })

  it('keeps worker drops that carry an errorDetail and DMARC errors', () => {
    const logs = [
      createLog({ sessionId: 's1', action: 'worker', status: 'dropped', errorDetail: 'Worker threw exception' }),
      createLog({ sessionId: 's2', status: 'error', dkim: 'fail', dmarc: 'fail', errorDetail: 'DMARC checks failed' }),
    ]

    const result = filterEmailFailures(logs)
    assert.deepEqual(result.failures.map(f => f.sessionId), ['s1', 's2'])
    assert.equal(result.recoveredCount, 0)
  })

  it('suppresses transient failures when the same (messageId, to) is later delivered', () => {
    const logs = [
      createLog({
        sessionId: 'retry-1',
        messageId: '<retry@amazonses.com>',
        datetime: '2026-12-07T02:30:29Z',
        status: 'deliveryFailed',
        errorDetail: 'TLS error',
      }),
      createLog({
        sessionId: 'retry-2',
        messageId: '<retry@amazonses.com>',
        datetime: '2026-12-07T02:33:39Z',
        status: 'delivered',
        errorDetail: '',
      }),
    ]

    const result = filterEmailFailures(logs)
    assert.equal(result.failures.length, 0)
    assert.equal(result.recoveredCount, 1)
  })

  it('keeps all failed retries when no subsequent delivery succeeds', () => {
    const logs = [
      createLog({
        sessionId: 'Mubt36sFlQGf',
        messageId: '<retry@amazonses.com>',
        datetime: '2026-12-07T02:30:29Z',
        status: 'deliveryFailed',
        errorDetail: 'TLS error',
      }),
      createLog({
        sessionId: '0hDJvnmixcKP',
        messageId: '<retry@amazonses.com>',
        datetime: '2026-12-07T02:33:39Z',
        status: 'deliveryFailed',
        errorDetail: 'TLS error',
      }),
    ]

    const result = filterEmailFailures(logs)
    assert.deepEqual(result.failures.map(f => f.sessionId), ['Mubt36sFlQGf', '0hDJvnmixcKP'])
    assert.equal(result.recoveredCount, 0)
  })

  it('does not let one recipient delivery suppress a different recipient failure with the same messageId', () => {
    const logs = [
      createLog({
        sessionId: 's-ok',
        messageId: '<shared@example.com>',
        to: 'a@muxiu1997.com',
        datetime: '2026-12-07T02:31:00Z',
        status: 'delivered',
      }),
      createLog({
        sessionId: 's-fail',
        messageId: '<shared@example.com>',
        to: 'b@muxiu1997.com',
        datetime: '2026-12-07T02:30:00Z',
        status: 'deliveryFailed',
        errorDetail: 'Mailbox unavailable',
      }),
    ]

    const result = filterEmailFailures(logs)
    assert.deepEqual(result.failures.map(f => f.sessionId), ['s-fail'])
    assert.equal(result.recoveredCount, 0)
  })

  it('does not match logs with empty messageId or failures occurring after an earlier delivery', () => {
    const logs = [
      createLog({ sessionId: 'empty-ok', messageId: '', datetime: '2026-12-07T02:31:00Z', status: 'delivered' }),
      createLog({ sessionId: 'empty-fail', messageId: '', datetime: '2026-12-07T02:30:00Z', status: 'deliveryFailed', errorDetail: 'Oops' }),
      createLog({ sessionId: 'early-ok', messageId: '<dup@example.com>', datetime: '2026-12-07T02:00:00Z', status: 'delivered' }),
      createLog({ sessionId: 'late-fail', messageId: '<dup@example.com>', datetime: '2026-12-07T02:30:00Z', status: 'error', errorDetail: 'Rejected' }),
    ]

    const result = filterEmailFailures(logs)
    assert.deepEqual(result.failures.map(f => f.sessionId), ['empty-fail', 'late-fail'])
    assert.equal(result.recoveredCount, 0)
  })
})
