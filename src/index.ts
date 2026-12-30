import dayjs from 'dayjs'
import timezone from 'dayjs/plugin/timezone.js'
import utc from 'dayjs/plugin/utc.js'
import { getEmailRoutingRawLogs } from './services/cloudflare'
import { sendResendNotification } from './services/resend'
import { filterEmailFailures, getUtcDateRange } from './utils/monitor'

dayjs.extend(utc)
dayjs.extend(timezone)

const REQUIRED_ENV_KEYS = [
  'CF_API_TOKEN',
  'ZONE_ID',
  'TIMEZONE',
  'RESEND_API_KEY',
  'RESEND_FROM',
  'RESEND_TO',
] as const

function assertRequiredEnv(env: Env) {
  const missing = REQUIRED_ENV_KEYS.filter(key => !env[key]?.trim())
  if (missing.length > 0)
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`)
}

/**
 * Get email forwarding failure details for a specific date
 */
async function getEmailFailures(env: Env, date: dayjs.Dayjs) {
  const tz = env.TIMEZONE
  const { dateStr, datetimeStart, datetimeEnd } = getUtcDateRange(date, tz)

  console.info(`[Monitor] Starting check for date: ${dateStr} (${tz}, UTC range: ${datetimeStart} ~ ${datetimeEnd})`)

  const rawResult = await getEmailRoutingRawLogs(
    env.CF_API_TOKEN,
    env.ZONE_ID,
    datetimeStart,
    datetimeEnd,
  )

  const logs = rawResult.viewer?.zones[0]?.emailRoutingAdaptive || []
  const { failures, recoveredCount } = filterEmailFailures(logs)

  console.info(`[Monitor] Processed ${logs.length} logs, found ${failures.length} failures (${recoveredCount} recovered by retry).`)

  return {
    totalFailed: failures.length,
    failures,
    dateStr,
  }
}

export default {
  async scheduled(_, env) {
    console.log('[Cron] Scheduled trigger started')
    assertRequiredEnv(env)

    const yesterday = dayjs().tz(env.TIMEZONE).subtract(1, 'day')

    try {
      const { totalFailed, failures, dateStr } = await getEmailFailures(env, yesterday)
      if (totalFailed > 0) {
        await sendResendNotification(env, failures, totalFailed, dateStr)
      }
      else {
        console.info(`[Monitor] No failures found for ${dateStr}.`)
      }
    }
    catch (error) {
      console.error('[Monitor] Critical error during execution:', error)
      throw error
    }
  },
} satisfies ExportedHandler<Env>
