import type { EmailRoutingLog } from '../types'
import dayjs from 'dayjs'
import timezone from 'dayjs/plugin/timezone.js'
import utc from 'dayjs/plugin/utc.js'

dayjs.extend(utc)
dayjs.extend(timezone)

export interface UtcDateRange {
  dateStr: string
  datetimeStart: string
  datetimeEnd: string
}

export interface FailureFilterResult {
  failures: EmailRoutingLog[]
  recoveredCount: number
}

/**
 * Compute the exact UTC half-open interval [start, end) for a calendar date in the given IANA timezone.
 */
export function getUtcDateRange(date: dayjs.Dayjs, tz: string): UtcDateRange {
  const dateStr = date.tz(tz).format('YYYY-MM-DD')
  const nextDateStr = dayjs.utc(dateStr).add(1, 'day').format('YYYY-MM-DD')
  const datetimeStart = dayjs.tz(`${dateStr} 00:00:00`, tz).utc().format('YYYY-MM-DDTHH:mm:ss[Z]')
  const datetimeEnd = dayjs.tz(`${nextDateStr} 00:00:00`, tz).utc().format('YYYY-MM-DDTHH:mm:ss[Z]')

  return {
    dateStr,
    datetimeStart,
    datetimeEnd,
  }
}

function getDeliveryKey(log: EmailRoutingLog): string | null {
  const messageId = log.messageId?.trim()
  if (!messageId)
    return null
  return `${messageId}\0${(log.to || '').trim().toLowerCase()}`
}

function isCleanlyDelivered(log: EmailRoutingLog): boolean {
  return log.status === 'delivered' && (!log.errorDetail || log.errorDetail === '')
}

function isIgnoredWorkerDrop(log: EmailRoutingLog): boolean {
  return log.action === 'worker' && log.status === 'dropped' && (!log.errorDetail || log.errorDetail === '')
}

/**
 * Filter Email Routing logs to actionable failures, excluding clean worker drops
 * and transient failures whose (messageId, to) was subsequently delivered on retry.
 */
export function filterEmailFailures(logs: EmailRoutingLog[]): FailureFilterResult {
  const latestDeliveredAt = new Map<string, number>()

  for (const log of logs) {
    if (!isCleanlyDelivered(log))
      continue

    const key = getDeliveryKey(log)
    const timestamp = dayjs(log.datetime).valueOf()
    if (key && !Number.isNaN(timestamp)) {
      const prev = latestDeliveredAt.get(key)
      if (prev === undefined || timestamp > prev)
        latestDeliveredAt.set(key, timestamp)
    }
  }

  let recoveredCount = 0
  const failures = logs.filter((log) => {
    const isPotentiallyFailed = (log.errorDetail && log.errorDetail !== '') || log.status !== 'delivered'
    if (!isPotentiallyFailed || isIgnoredWorkerDrop(log))
      return false

    const deliveryKey = getDeliveryKey(log)
    const deliveredAt = deliveryKey ? latestDeliveredAt.get(deliveryKey) : undefined
    const failedAt = dayjs(log.datetime).valueOf()
    if (deliveredAt !== undefined && !Number.isNaN(failedAt) && deliveredAt >= failedAt) {
      recoveredCount++
      return false
    }

    return true
  })

  return {
    failures,
    recoveredCount,
  }
}
