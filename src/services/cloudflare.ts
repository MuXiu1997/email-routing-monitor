import type { EmailRoutingLogs } from '../types'

interface GraphQLResponse<T> {
  data?: T
  errors?: Array<{ message: string, [key: string]: unknown }> | null
}

export async function queryGraphQL<T>(
  apiToken: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<T> {
  const response = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query, variables }),
  })

  if (!response.ok) {
    const body = await response.text().catch(() => '')
    const detail = body ? ` - ${body.slice(0, 500)}` : ''
    throw new Error(`Cloudflare API error: ${response.status} ${response.statusText}${detail}`)
  }

  const { data, errors } = await response.json() as GraphQLResponse<T>

  // Only throw if errors is a non-empty array (ignoring null or empty array)
  if (errors && Array.isArray(errors) && errors.length > 0) {
    throw new Error(`GraphQL Error: ${JSON.stringify(errors)}`)
  }

  if (data === undefined) {
    throw new Error('GraphQL Error: missing data in response')
  }

  return data
}

export async function getEmailRoutingRawLogs(
  apiToken: string,
  zoneTag: string,
  datetimeStart: string,
  datetimeEnd: string,
) {
  console.info(`[Cloudflare] Fetching logs between ${datetimeStart} and ${datetimeEnd}`)
  const query = `
    query GetEmailRoutingRawLogs($zoneTag: String!, $datetimeStart: DateTime!, $datetimeEnd: DateTime!) {
      viewer {
        zones(filter: { zoneTag: $zoneTag }) {
          emailRoutingAdaptive(filter: { datetime_geq: $datetimeStart, datetime_lt: $datetimeEnd }, limit: 10000) {
            action
            arc
            datetime
            dkim
            dmarc
            errorDetail
            eventType
            from
            isNDR
            isSpam
            messageId
            ruleMatched
            sampleInterval
            sessionId
            spamScore
            spamThreshold
            spf
            status
            subject
            to
          }
        }
      }
    }
  `

  try {
    const result = await queryGraphQL<EmailRoutingLogs>(apiToken, query, {
      zoneTag,
      datetimeStart,
      datetimeEnd,
    })
    return result
  }
  catch (error) {
    console.error('[Cloudflare] API Query Failed:', error)
    throw error
  }
}
