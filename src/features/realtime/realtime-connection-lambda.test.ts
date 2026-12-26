import { createHmac, hkdfSync } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { REALTIME_OTHER_REPLIES, REALTIME_PING_REPLY, REALTIME_TYPING_REPLIES } from './realtime-replies.fixture'

/**
 * Round ARCH (Phase 5) and owner, 26 Dec 2026: the realtime connection Lambda answers the heartbeat ping (the answer
 * now reaches the client through the $default route response) and records the ping's time at most every 2 minutes;
 * it allows at most 10 live connections per member, where a connection with no sign of life in 16 minutes does not
 * count and is never closed or removed for it; expired rows are removed and not counted. Its replies are exactly the
 * bodies in realtime-replies.fixture.ts.
 */
type Row = { connection_id: { S: string }; profile_id?: { S: string }; expires_at: { N: string }; connected_at?: { N: string }; last_ping_at?: { N: string }; last_typing_at?: { N: string } }
const state = vi.hoisted(() => ({
  rows: new Map<string, Record<string, { S?: string; N?: string }>>(),
  commands: [] as Array<{ name: string; input: Record<string, unknown> }>,
  failUpdates: false,
}))

vi.mock('@aws-sdk/client-dynamodb', () => {
  class Command { constructor(public input: Record<string, unknown>) {} }
  class QueryCommand extends Command {}
  class DeleteItemCommand extends Command {}
  class PutItemCommand extends Command {}
  class GetItemCommand extends Command {}
  class UpdateItemCommand extends Command {}
  const key = (input: Record<string, unknown>) => (input.Key as { connection_id: { S: string } }).connection_id.S
  class DynamoDBClient {
    async send(command: Command) {
      state.commands.push({ name: command.constructor.name, input: command.input })
      if (command instanceof QueryCommand) {
        const profileId = (command.input.ExpressionAttributeValues as Record<string, { S: string }>)[':profileId'].S
        return { Items: [...state.rows.values()].filter((row) => row.profile_id?.S === profileId).map((row) => ({ connection_id: row.connection_id, expires_at: row.expires_at })) }
      }
      if (command instanceof GetItemCommand) return { Item: state.rows.get(key(command.input)) }
      if (command instanceof DeleteItemCommand) { state.rows.delete(key(command.input)); return {} }
      if (command instanceof PutItemCommand) {
        const item = command.input.Item as Record<string, { S?: string; N?: string }>
        state.rows.set(item.connection_id.S!, item)
        return {}
      }
      if (command instanceof UpdateItemCommand) {
        if (state.failUpdates) throw Object.assign(new Error('throttled'), { name: 'ProvisionedThroughputExceededException' })
        const row = state.rows.get(key(command.input))
        const values = command.input.ExpressionAttributeValues as Record<string, { N: string }>
        const conditionFails = !row || (String(command.input.ConditionExpression).includes('last_typing_at <= :cutoff')
          && row.last_typing_at && Number(row.last_typing_at.N) > Number(values[':cutoff'].N))
        if (conditionFails) throw Object.assign(new Error('condition'), { name: 'ConditionalCheckFailedException' })
        const attribute = String(command.input.UpdateExpression).match(/SET (\w+) = :now/)![1]
        row[attribute] = { N: values[':now'].N }
        return {}
      }
      return {}
    }
  }
  return { DynamoDBClient, QueryCommand, DeleteItemCommand, PutItemCommand, GetItemCommand, UpdateItemCommand }
})
vi.mock('@aws-sdk/client-apigatewaymanagementapi', () => ({
  ApiGatewayManagementApiClient: class { async send() { return {} } },
  PostToConnectionCommand: class { constructor(public input: unknown) {} },
}))
vi.mock('@aws-sdk/client-secrets-manager', () => ({
  SecretsManagerClient: class { async send() { return { SecretString: 'q'.repeat(48) } } },
  GetSecretValueCommand: class { constructor(public input: unknown) {} },
}))

process.env.REALTIME_CONNECTIONS_TABLE = 'connections'
process.env.REALTIME_TICKET_SECRET_ARN = 'arn:aws:secretsmanager:ap-south-1:000000000000:secret:test'
const lambda = await import('../../../infra/aws/app/lambda/realtime-connection.mjs')
const { handler, MAX_CONNECTIONS_PER_MEMBER, LIVE_CONNECTION_WINDOW_SECONDS, PING_RECORD_INTERVAL_SECONDS, forgetRecordedPings, TYPING_TOKEN_KEY_INFO } = lambda

const PROFILE = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const CONVERSATION = '33333333-3333-4333-8333-333333333333'
const nowSeconds = () => Math.floor(Date.now() / 1000)
const row = (id: string, options: { expiresIn?: number; connectedAgo?: number; pingedAgo?: number; profileId?: string } = {}): Row => ({
  connection_id: { S: id },
  profile_id: { S: options.profileId ?? PROFILE },
  expires_at: { N: String(nowSeconds() + (options.expiresIn ?? 3600)) },
  connected_at: { N: String(nowSeconds() - (options.connectedAgo ?? 60)) },
  ...(options.pingedAgo !== undefined ? { last_ping_at: { N: String(nowSeconds() - options.pingedAgo) } } : {}),
})
const put = (...rows: Row[]) => rows.forEach((item) => state.rows.set(item.connection_id.S, item))
const connect = (connectionId = 'new-connection') => handler({
  requestContext: { connectionId, routeKey: '$connect', authorizer: { profileId: PROFILE, connectionExpiresAt: String(nowSeconds() + 3600) } },
})
const message = (body: string, connectionId = 'c1') => handler({ requestContext: { connectionId, routeKey: '$default', domainName: 'x', stage: 'live' }, body })
const named = (name: string) => state.commands.filter((command) => command.name === name)

function typingToken(actorId: string, targetProfileId: string) {
  const key = Buffer.from(hkdfSync('sha256', 'q'.repeat(48), Buffer.alloc(0), TYPING_TOKEN_KEY_INFO, 32))
  const expiresAt = nowSeconds() + 3600
  return `${expiresAt}.${createHmac('sha256', key).update(`typing\n${actorId}\n${CONVERSATION}\n${targetProfileId}\n${expiresAt}`).digest('base64url')}`
}
const typing = (overrides: Record<string, unknown> = {}) => message(JSON.stringify({
  action: 'typing', conversationId: CONVERSATION, targetProfileId: OTHER, isTyping: true, typingToken: typingToken(PROFILE, OTHER), ...overrides,
}))

beforeEach(() => {
  state.rows = new Map()
  state.commands = []
  state.failUpdates = false
  forgetRecordedPings()
})

describe('realtime connection Lambda: ping', () => {
  it('answers a ping with exactly {"pong":true} and records its time on the connection, never creating a row', async () => {
    put(row('c1'))
    expect(await message('{"action":"ping"}')).toEqual({ statusCode: 200, body: REALTIME_PING_REPLY })
    expect(Number(state.rows.get('c1')!.last_ping_at!.N)).toBeGreaterThanOrEqual(nowSeconds() - 1)
    const [update] = named('UpdateItemCommand')
    expect(update!.input.ConditionExpression).toBe('attribute_exists(connection_id)')

    state.commands = []
    expect(await message('{"action":"ping"}', 'closed-connection')).toEqual({ statusCode: 200, body: REALTIME_PING_REPLY })
    expect(state.rows.has('closed-connection')).toBe(false)
    expect(named('UpdateItemCommand')).toHaveLength(0)
  })

  it(`writes a ping's time at most every ${PING_RECORD_INTERVAL_SECONDS} seconds per connection`, async () => {
    expect(PING_RECORD_INTERVAL_SECONDS).toBe(120)
    put(row('c1'))
    await message('{"action":"ping"}')
    state.commands = []
    // The app pings every 60 seconds: the next ping is remembered here and costs nothing.
    await message('{"action":"ping"}')
    expect(state.commands).toEqual([])

    // Another Lambda instance (nothing remembered) reads, sees the recent write and does not write again.
    forgetRecordedPings()
    await message('{"action":"ping"}')
    expect(named('GetItemCommand')).toHaveLength(1)
    expect(named('UpdateItemCommand')).toHaveLength(0)

    // Once the recorded ping is older than 2 minutes, the next ping writes again.
    forgetRecordedPings()
    state.commands = []
    state.rows.get('c1')!.last_ping_at = { N: String(nowSeconds() - PING_RECORD_INTERVAL_SECONDS - 1) }
    await message('{"action":"ping"}')
    expect(named('UpdateItemCommand')).toHaveLength(1)
  })

  it('still answers the ping when recording it fails', async () => {
    put(row('c1'))
    state.failUpdates = true
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(await message('{"action":"ping"}')).toEqual({ statusCode: 200, body: REALTIME_PING_REPLY })
    expect(errors).toHaveBeenCalledWith('[realtime_ping_record_error]', 'ProvisionedThroughputExceededException')
    errors.mockRestore()
  })
})

describe('realtime connection Lambda: the exact replies a client receives', () => {
  it('sends exactly the typing replies the website and the app are tested to ignore', async () => {
    put(row('c1'), row('other-1', { profileId: OTHER }))
    expect(await typing()).toEqual({ statusCode: 200, body: REALTIME_TYPING_REPLIES.accepted })
    expect(await typing()).toEqual({ statusCode: 429, body: REALTIME_TYPING_REPLIES.rateLimited })
    expect(await typing({ typingToken: 'garbage' })).toEqual({ statusCode: 403, body: REALTIME_TYPING_REPLIES.notAllowed })
    expect(await typing({ isTyping: 'yes' })).toEqual({ statusCode: 400, body: REALTIME_TYPING_REPLIES.invalidPayload })
    expect(await typing({ targetProfileId: PROFILE, typingToken: typingToken(PROFILE, PROFILE) })).toEqual({ statusCode: 400, body: REALTIME_TYPING_REPLIES.invalidTarget })
    state.rows.delete('c1')
    expect(await typing()).toEqual({ statusCode: 401, body: REALTIME_TYPING_REPLIES.authenticationRequired })
  })

  it('refuses other client messages with exactly the listed bodies', async () => {
    expect(await message('{"action":"shout"}')).toEqual({ statusCode: 400, body: REALTIME_OTHER_REPLIES.unsupported })
    expect(await message('not json')).toEqual({ statusCode: 400, body: REALTIME_OTHER_REPLIES.invalidJson })
  })
})

describe('realtime connection Lambda: connection limit', () => {
  it(`accepts up to ${MAX_CONNECTIONS_PER_MEMBER} live connections per member and refuses the next`, async () => {
    expect(MAX_CONNECTIONS_PER_MEMBER).toBe(10)
    put(...Array.from({ length: 9 }, (_, index) => row(`live-${index}`)))
    expect((await connect()).statusCode).toBe(200)
    // Under the limit, connecting reads no rows one by one.
    expect(named('GetItemCommand')).toHaveLength(0)
    expect(named('PutItemCommand')).toHaveLength(1)

    state.commands = []
    expect(await connect('one-more')).toEqual({ statusCode: 429, body: '{"error":"too_many_connections"}' })
    expect(named('PutItemCommand')).toHaveLength(0)
  })

  it('does not count a connection with no ping or connect in 16 minutes, and never closes or removes it', async () => {
    expect(LIVE_CONNECTION_WINDOW_SECONDS).toBe(16 * 60)
    put(
      ...Array.from({ length: 7 }, (_, index) => row(`live-${index}`, { connectedAgo: 3600 - 60, pingedAgo: 60 })),
      row('just-connected', { connectedAgo: 30 }),
      row('quiet-but-alive', { connectedAgo: 3000, pingedAgo: LIVE_CONNECTION_WINDOW_SECONDS - 60 }),
      row('dead-1', { connectedAgo: 3000, pingedAgo: LIVE_CONNECTION_WINDOW_SECONDS + 1 }),
      row('dead-2', { connectedAgo: LIVE_CONNECTION_WINDOW_SECONDS + 1 }),
    )
    expect((await connect()).statusCode).toBe(200)
    expect(named('DeleteItemCommand')).toHaveLength(0)
    expect(state.rows.has('dead-1')).toBe(true)
    expect(state.rows.has('dead-2')).toBe(true)

    // With the new one, 10 are live again: the next is refused (two missed website pings still count as live).
    state.commands = []
    expect((await connect('eleventh')).statusCode).toBe(429)
  })

  it('does not count expired rows, and removes them', async () => {
    put(
      ...Array.from({ length: 9 }, (_, index) => row(`live-${index}`)),
      row('stale-1', { expiresIn: -10 }),
      row('stale-2', { expiresIn: -10 }),
    )
    expect((await connect()).statusCode).toBe(200)
    const deleted = named('DeleteItemCommand').map((command) => (command.input.Key as { connection_id: { S: string } }).connection_id.S)
    expect(deleted.sort()).toEqual(['stale-1', 'stale-2'])
  })
})
