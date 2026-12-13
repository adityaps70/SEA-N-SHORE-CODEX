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
  status: 400 | 401 | 403 | 404 | 500,
  code: MobileErrorCode,
  message: string,
  headers?: HeadersInit,
) {
  return mobileJson({ error: { code, message } }, { status, headers })
}
