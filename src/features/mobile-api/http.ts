/**
 * Mobile app (API v1): the one JSON shape every /api/mobile/v1 route answers with.
 *
 * Success: the route's own JSON object. Failure: `{ error: { code, message } }`, where `code` is stable (the app
 * branches on it) and `message` is plain English the app may show. Never cached: every answer is for one member.
 */
export const MOBILE_API_VERSION = 1

export type MobileErrorCode =
  | 'auth_required'
  | 'session_revoked'
  | 'not_permitted'
  | 'not_found'
  | 'invalid_request'
  | 'server_error'
  // Sign-in (API v1, Dec 2026)
  | 'invalid_credentials'
  | 'email_not_confirmed'
  | 'password_reset_required'
  | 'password_change_required'
  | 'mfa_code_invalid'
  | 'challenge_expired'
  | 'too_many_attempts'
  | 'session_ended'
  | 'temporarily_unavailable'
  | 'not_available'
  // Account deletion: the password the member typed is wrong (403, so the app does not sign out)
  | 'password_incorrect'
  // Google sign-in: Cognito turned the app's code down (start again)
  | 'sign_in_failed'
  // Sign in with Apple: the email belongs to an account Apple can't sign in to (use email and password)
  | 'account_exists'
  // App sign-up's bot check (App Attest / Play Integrity)
  | 'app_check_failed'
  // Terms acceptance
  | 'terms_changed'
  // A sensitive action (billing, two-step, email change) after an old sign-in: sign in again first
  | 'recent_sign_in_required'
  // Messages and network: already done, or the message replied to is gone
  | 'conflict'
  // A daily limit (connection requests, a recruiter's new conversations) or a waiting period
  | 'limit_reached'
  // Messages: the platform's safety filter refused the text (nothing was stored or sent)
  | 'content_blocked'
  // A screen that needs the member's professional profile, before onboarding is finished
  | 'onboarding_required'
  // Posts and comments: the website's per-member quota (reacting or commenting very quickly); try again later
  | 'rate_limited'
  // Events: a paid ticket is bought on the website (the app takes no payments); the answer carries the event's webUrl
  | 'payment_required'

const NO_STORE = 'private, no-store'

function withNoStore(headers?: HeadersInit) {
  const merged = new Headers(headers)
  merged.set('Cache-Control', NO_STORE)
  return merged
}

export function mobileJson(body: Record<string, unknown>, init: { status?: number; headers?: HeadersInit } = {}) {
  return Response.json(body, { status: init.status ?? 200, headers: withNoStore(init.headers) })
}

export function mobileError(
  status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 429 | 500 | 503,
  code: MobileErrorCode,
  message: string,
  headers?: HeadersInit,
) {
  return mobileJson({ error: { code, message } }, { status, headers })
}

/** Request bodies the mobile API reads are small JSON objects; anything larger is refused unread. */
export const MOBILE_BODY_MAX_BYTES = 16 * 1024

export type MobileBodyResult = { ok: true; body: unknown } | { ok: false; response: Response }

/**
 * The request's JSON body, or the mobile error to answer with (wrong type, too large, not JSON). `maxBytes` is for the
 * few routes that carry long text (a post may be 5,000 characters, up to 4 bytes each).
 */
export async function readMobileJsonBody(request: Request, maxBytes = MOBILE_BODY_MAX_BYTES): Promise<MobileBodyResult> {
  const type = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  if (type !== 'application/json') {
    return { ok: false, response: mobileError(415, 'invalid_request', 'Send the request as JSON.') }
  }
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false, response: mobileError(413, 'invalid_request', 'The request is too large.') }
  }
  let text: string
  try {
    text = await request.text()
  } catch {
    return { ok: false, response: mobileError(400, 'invalid_request', 'The request could not be read.') }
  }
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    return { ok: false, response: mobileError(413, 'invalid_request', 'The request is too large.') }
  }
  try {
    return { ok: true, body: JSON.parse(text) as unknown }
  } catch {
    return { ok: false, response: mobileError(400, 'invalid_request', 'The request is not valid JSON.') }
  }
}

/**
 * The `action` named in a JSON body, read from a copy so the route's handler still reads the body itself. One text path
 * the edge firewall exempts (POST /posts, POST /messages) serves more than one action, with every id in the body; a
 * body without a string `action`, or one that can't be read, gives null and goes to the path's original handler,
 * which answers any error.
 */
export async function mobileBodyAction(request: Request, maxBytes = MOBILE_BODY_MAX_BYTES): Promise<string | null> {
  const body = await readMobileJsonBody(request.clone(), maxBytes)
  if (!body.ok || typeof body.body !== 'object' || body.body === null || Array.isArray(body.body)) return null
  const action = (body.body as { action?: unknown }).action
  return typeof action === 'string' ? action : null
}
