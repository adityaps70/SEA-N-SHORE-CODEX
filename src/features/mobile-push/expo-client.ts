/**
 * Expo's push service (owner, 17 Dec 2026): it passes each push to Google (FCM) or Apple (APNs). Only the access token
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
  /**
   * Replace, don't stack (owner, 26 Dec 2026): pushes with the same collapseId replace each other on iOS (shown and in
   * transit) and in transit on Android; the same tag replaces a shown one on Android. Expo's message request format.
   */
  collapseId?: string
  tag?: string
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

/** Keeps only plain, printable text of an Expo error field, cut short (it ends up in logs and on the queue row). */
function cleanExpoText(value: unknown, max: number) {
  if (typeof value !== 'string') return ''
  return value.replace(/[^\x20-\x7E]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

/**
 * Expo's reason for a refused request, from its JSON body ({ errors: [{ code, message }] }), e.g.
 * "expo_http_401 UNAUTHORIZED: ...". Never the request's headers or the access token: if Expo's message ever held the
 * token it is replaced with "[token]".
 */
export function describeExpoRefusal(status: number, body: unknown, accessToken: string) {
  const errors = body && typeof body === 'object' && Array.isArray((body as { errors?: unknown }).errors)
    ? (body as { errors: unknown[] }).errors
    : []
  const first = errors.find((error): error is Record<string, unknown> => Boolean(error) && typeof error === 'object')
  const code = cleanExpoText(first?.code, 60)
  let message = cleanExpoText(first?.message, 200)
  if (accessToken && message.includes(accessToken)) message = message.split(accessToken).join('[token]')
  const reason = [code, message].filter(Boolean).join(': ')
  return reason ? `expo_http_${status} ${reason}` : `expo_http_${status}`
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
    if (!response.ok) {
      // Expo's error code and message (e.g. UNAUTHORIZED for a token it does not accept), so a refusal can be read
      // from the worker's log. Only the response body is read; the token is never part of what is kept.
      const body = await response.json().catch(() => null)
      const reason = describeExpoRefusal(response.status, body, input.accessToken)
      // A refused token (401/403) is retried like a busy Expo: the sweep stops at once instead of failing every
      // queued push, and pushes go out once the token's role is fixed (the 60-minute staleness rule still applies).
      const retryable = response.status === 429 || response.status >= 500 || response.status === 401 || response.status === 403
      throw new ExpoPushError(reason, retryable)
    }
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

/** Key names that obviously hold the token when a JSON secret has more than one key. */
const EXPO_TOKEN_KEYS = ['EXPO_PUSH_ACCESS_TOKEN', 'EXPO_ACCESS_TOKEN', 'EXPO_TOKEN', 'accessToken', 'access_token', 'token']

/** A usable token is one word of printable characters (it goes in an Authorization header). */
function usableToken(value: unknown) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed && /^[\x21-\x7E]+$/.test(trimmed) ? trimmed : null
}

/**
 * The access token from the secret's text (owner, 25 Dec 2026), trimmed:
 * - plain text: the text itself;
 * - JSON holding one value, e.g. {"EXPO_ACCESS_TOKEN":"..."} (any key name), or a JSON string: that value;
 * - JSON with several keys: only the value of one obvious key name (EXPO_TOKEN_KEYS), if exactly one is there;
 * - anything else (an empty value, a number, an array, broken JSON, text with spaces): null, so pushes stay off and
 *   the worker logs "disabled: token" once. The value itself is never logged or put in an error.
 */
export function parseExpoSecret(raw: string | null | undefined): string | null {
  const text = raw?.trim()
  if (!text) return null
  if (!/^[{["]/.test(text)) return usableToken(text)
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof parsed === 'string') return usableToken(parsed)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const entries = Object.entries(parsed as Record<string, unknown>)
  if (entries.length === 1) return usableToken(entries[0]![1])
  const named = entries.filter(([key]) => EXPO_TOKEN_KEYS.includes(key))
  return named.length === 1 ? usableToken(named[0]![1]) : null
}

/** Tests only: forget the cached token. */
export function resetExpoPushAccessTokenCache() {
  cachedToken = null
}

/** The access token, cached for 10 minutes. Null when none is configured (pushes stay off). */
export async function loadExpoPushAccessToken(environment: Record<string, string | undefined> = process.env): Promise<string | null> {
  const direct = parseExpoSecret(environment.EXPO_PUSH_ACCESS_TOKEN)
  if (direct) return direct
  const secretId = environment.EXPO_PUSH_SECRET_ID?.trim()
  if (!secretId) return null
  if (cachedToken && Date.now() - cachedToken.at < 10 * 60_000) return cachedToken.value
  const { GetSecretValueCommand, SecretsManagerClient } = await import('@aws-sdk/client-secrets-manager')
  const response = await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: secretId }))
  const value = parseExpoSecret(response.SecretString)
  cachedToken = { value, at: Date.now() }
  return value
}

/** Pushes run only once migration 0124 has run and the switch is set (owner: after the January deploy). */
export function mobilePushEnabled(environment: Record<string, string | undefined> = process.env) {
  return environment.MOBILE_PUSH_ENABLED === '1'
}
