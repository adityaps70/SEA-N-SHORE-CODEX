/**
 * Expo's push service (owner, 18 Dec 2026): it passes each push to Google (FCM) or Apple (APNs). Only the access token
 * ("enhanced security for push notifications" on the Expo project) authorizes a send; it comes from Secrets Manager
 * (EXPO_PUSH_SECRET_ID) or EXPO_PUSH_ACCESS_TOKEN, and is never logged.
 */
export const EXPO_PUSH_SEND_URL = 'https://exp.host/--/api/v2/push/send'
export const EXPO_PUSH_RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts'
/** Expo takes at most 100 messages per send and 1000 ids per receipts request. */
export const EXPO_SEND_BATCH = 100
export const EXPO_RECEIPTS_BATCH = 1000

export type ExpoPushMessage = {
  to: string
  body: string
  data: Record<string, unknown>
  sound: 'default'
  priority: 'high'
  channelId: string
}

export type ExpoTicket =
  | { status: 'ok'; id: string }
  | { status: 'error'; message?: string; details?: { error?: string } }

export type ExpoReceipt = { status: 'ok' } | { status: 'error'; message?: string; details?: { error?: string } }

export class ExpoPushError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message)
    this.name = 'ExpoPushError'
  }
}

type Fetch = typeof fetch

export function createExpoPushClient(input: { accessToken: string; fetch?: Fetch }) {
  const doFetch = input.fetch ?? fetch
  async function post(url: string, body: unknown) {
    let response: Response
    try {
      response = await doFetch(url, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'accept-encoding': 'gzip, deflate',
          'content-type': 'application/json',
          authorization: `Bearer ${input.accessToken}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      })
    } catch {
      throw new ExpoPushError('expo_unreachable', true)
    }
    if (response.status === 429 || response.status >= 500) throw new ExpoPushError(`expo_http_${response.status}`, true)
    if (!response.ok) throw new ExpoPushError(`expo_http_${response.status}`, false)
    return response.json() as Promise<{ data?: unknown; errors?: unknown }>
  }

  return {
    /** One ticket per message, in order. */
    async send(messages: ExpoPushMessage[]): Promise<ExpoTicket[]> {
      if (!messages.length) return []
      if (messages.length > EXPO_SEND_BATCH) throw new Error('expo_send_batch_too_large')
      const body = await post(EXPO_PUSH_SEND_URL, messages)
      if (!Array.isArray(body.data) || body.data.length !== messages.length) throw new ExpoPushError('expo_bad_response', true)
      return body.data as ExpoTicket[]
    },
    async receipts(ids: string[]): Promise<Record<string, ExpoReceipt>> {
      if (!ids.length) return {}
      if (ids.length > EXPO_RECEIPTS_BATCH) throw new Error('expo_receipts_batch_too_large')
      const body = await post(EXPO_PUSH_RECEIPTS_URL, { ids })
      return body.data && typeof body.data === 'object' ? body.data as Record<string, ExpoReceipt> : {}
    },
  }
}

export type ExpoPushClient = ReturnType<typeof createExpoPushClient>

let cachedToken: { value: string | null; at: number } | null = null

/** The access token, cached for 10 minutes. Null when none is configured (pushes stay off). */
export async function loadExpoPushAccessToken(environment: Record<string, string | undefined> = process.env): Promise<string | null> {
  const direct = environment.EXPO_PUSH_ACCESS_TOKEN?.trim()
  if (direct) return direct
  const secretId = environment.EXPO_PUSH_SECRET_ID?.trim()
  if (!secretId) return null
  if (cachedToken && Date.now() - cachedToken.at < 10 * 60_000) return cachedToken.value
  const { GetSecretValueCommand, SecretsManagerClient } = await import('@aws-sdk/client-secrets-manager')
  const response = await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: secretId }))
  const value = response.SecretString?.trim() || null
  cachedToken = { value, at: Date.now() }
  return value
}

/** Pushes run only once migration 0124 has run and the switch is set (owner: after the January deploy). */
export function mobilePushEnabled(environment: Record<string, string | undefined> = process.env) {
  return environment.MOBILE_PUSH_ENABLED === '1'
}
