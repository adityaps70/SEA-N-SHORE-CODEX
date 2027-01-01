/**
 * The exact replies a client gets back on the realtime socket since the $default route has a route response (owner,
 * 26 Dec 2026). The connection Lambda's tests pin that it sends exactly these bodies; the website's tests pin that a tab
 * ignores every one of them (none is an event envelope). The app (PR 75) treats only {"pong":true} as a ping answer and
 * ignores the rest. "Internal server error" is API Gateway's own body when the Lambda fails.
 */
export const REALTIME_PING_REPLY = '{"pong":true}'

export const REALTIME_TYPING_REPLIES = {
  accepted: '{"accepted":true}',
  rateLimited: '{"error":"typing_rate_limited"}',
  notAllowed: '{"error":"typing_not_allowed"}',
  invalidPayload: '{"error":"invalid_typing_payload"}',
  invalidTarget: '{"error":"invalid_typing_target"}',
  authenticationRequired: '{"error":"authentication_required"}',
} as const

export const REALTIME_OTHER_REPLIES = {
  unsupported: '{"error":"client_messages_not_supported"}',
  invalidJson: '{"error":"invalid_json"}',
  gatewayError: '{"message": "Internal server error", "connectionId":"c1", "requestId":"r1"}',
} as const
