import { createRealtimeTicketCodec } from './ticket'

/** The realtime authorizer (infra/aws/app/lambda/realtime-authorizer.mjs) accepts only this audience. */
export const REALTIME_AUDIENCE = 'sea-n-shore-realtime'
export const REALTIME_TTL_SECONDS = 60

function realtimeTicketSecret() {
  const secret = process.env.REALTIME_TICKET_SECRET?.trim()
  if (!secret) {
    throw new Error('Realtime ticket secret is not configured.')
  }
  return secret
}

function getRealtimeWebsocketUrl() {
  const value = process.env.REALTIME_WEBSOCKET_URL?.trim()
  if (!value) {
    throw new Error('Realtime WebSocket URL is not configured.')
  }

  const url = new URL(value)
  if (url.protocol !== 'wss:') {
    throw new Error('Realtime WebSocket URL must use wss.')
  }

  return url.toString().replace(/\/$/, '')
}

/**
 * The live-connection pass for one member, the same for the website and the app: valid for 60 seconds, for this
 * member only, with the WebSocket address to open it on.
 */
export function issueRealtimeTicket(profileId: string, now = new Date()) {
  const codec = createRealtimeTicketCodec({
    secret: realtimeTicketSecret(),
    audience: REALTIME_AUDIENCE,
    ttlSeconds: REALTIME_TTL_SECONDS,
  })
  const issued = codec.issue({ profileId, now })
  return { ...issued, webSocketUrl: getRealtimeWebsocketUrl() }
}
