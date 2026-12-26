import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Fake values only: no real Expo token appears in this file. */
const secretsManager = vi.hoisted(() => ({ send: vi.fn(), requests: [] as unknown[] }))

vi.mock('@aws-sdk/client-secrets-manager', () => ({
  SecretsManagerClient: class {
    async send(command: { input: unknown }) {
      secretsManager.requests.push(command.input)
      return secretsManager.send(command)
    }
  },
  GetSecretValueCommand: class { constructor(public input: unknown) {} },
}))

const {
  createExpoPushClient,
  describeExpoRefusal,
  ExpoPushError,
  loadExpoPushAccessToken,
  parseExpoSecret,
  resetExpoPushAccessTokenCache,
} = await import('./expo-client')

const FAKE = 'fake-expo-token_0123456789'
const ENV = { EXPO_PUSH_SECRET_ID: 'sea-n-shore/expo-push' }

describe('parseExpoSecret', () => {
  it('takes plain text, trimmed', () => {
    expect(parseExpoSecret(FAKE)).toBe(FAKE)
    expect(parseExpoSecret(`  ${FAKE}\n`)).toBe(FAKE)
  })

  it('takes JSON holding one value, whatever its key, trimmed', () => {
    expect(parseExpoSecret(JSON.stringify({ EXPO_ACCESS_TOKEN: FAKE }))).toBe(FAKE)
    expect(parseExpoSecret(JSON.stringify({ anything: ` ${FAKE} ` }))).toBe(FAKE)
    expect(parseExpoSecret(` ${JSON.stringify({ token: FAKE })}\n`)).toBe(FAKE)
    expect(parseExpoSecret(JSON.stringify(FAKE))).toBe(FAKE)
  })

  it('with several keys, takes only one obvious token key', () => {
    expect(parseExpoSecret(JSON.stringify({ EXPO_ACCESS_TOKEN: FAKE, note: 'robot' }))).toBe(FAKE)
    expect(parseExpoSecret(JSON.stringify({ a: FAKE, b: 'other' }))).toBeNull()
    expect(parseExpoSecret(JSON.stringify({ EXPO_ACCESS_TOKEN: FAKE, token: 'other' }))).toBeNull()
  })

  it('treats anything else as not configured', () => {
    for (const raw of [undefined, null, '', '   ', '{}', '[]', '{"a":""}', '{"a":42}', '{"a":{"b":"c"}}', '["x"]', '{broken', 'two words']) {
      expect(parseExpoSecret(raw)).toBeNull()
    }
  })
})

describe('loadExpoPushAccessToken', () => {
  beforeEach(() => {
    resetExpoPushAccessTokenCache()
    secretsManager.send.mockReset()
    secretsManager.requests.length = 0
  })

  it('reads the secret as plain text or as JSON with one value, and caches it', async () => {
    secretsManager.send.mockResolvedValueOnce({ SecretString: `${FAKE}\n` })
    expect(await loadExpoPushAccessToken(ENV)).toBe(FAKE)
    expect(secretsManager.requests).toEqual([{ SecretId: 'sea-n-shore/expo-push' }])
    expect(await loadExpoPushAccessToken(ENV)).toBe(FAKE)
    expect(secretsManager.send).toHaveBeenCalledTimes(1)

    resetExpoPushAccessTokenCache()
    secretsManager.send.mockResolvedValueOnce({ SecretString: JSON.stringify({ EXPO_ACCESS_TOKEN: ` ${FAKE} ` }) })
    expect(await loadExpoPushAccessToken(ENV)).toBe(FAKE)
  })

  it('is null (pushes stay off) for an unusable secret or none configured', async () => {
    secretsManager.send.mockResolvedValueOnce({ SecretString: JSON.stringify({ a: FAKE, b: FAKE }) })
    expect(await loadExpoPushAccessToken(ENV)).toBeNull()
    expect(await loadExpoPushAccessToken({})).toBeNull()
  })

  it('prefers EXPO_PUSH_ACCESS_TOKEN and never reads the secret then', async () => {
    expect(await loadExpoPushAccessToken({ ...ENV, EXPO_PUSH_ACCESS_TOKEN: ` ${FAKE} ` })).toBe(FAKE)
    expect(secretsManager.send).not.toHaveBeenCalled()
  })
})

describe('Expo refusals', () => {
  afterEach(() => vi.restoreAllMocks())

  const refusing = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }))
  const message = { to: 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]', body: 'x', data: {}, sound: 'default' as const, priority: 'high' as const, channelId: 'activity' }

  it('keeps Expo’s error code and message, never the token', async () => {
    const fetch = refusing(401, { errors: [{ code: 'UNAUTHORIZED', message: `The bearer token ${FAKE} is not authorized.` }] })
    const client = createExpoPushClient({ accessToken: FAKE, fetch })
    const error = await client.send([message]).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ExpoPushError)
    expect((error as Error).message).toBe('expo_http_401 UNAUTHORIZED: The bearer token [token] is not authorized.')
    expect((error as Error).message).not.toContain(FAKE)
    // A refused token stops the sweep and is retried later, rather than failing every queued push.
    expect((error as InstanceType<typeof ExpoPushError>).retryable).toBe(true)
  })

  it('still describes a refusal without a JSON body, and keeps other 4xx final', async () => {
    const fetch = vi.fn(async () => new Response('not json', { status: 400 }))
    const error = await createExpoPushClient({ accessToken: FAKE, fetch }).send([message]).catch((caught: unknown) => caught)
    expect((error as Error).message).toBe('expo_http_400')
    expect((error as InstanceType<typeof ExpoPushError>).retryable).toBe(false)
    expect(describeExpoRefusal(403, { errors: [{ code: 'FORBIDDEN\n', message: 'Robot\u0000 lacks access' }] }, FAKE)).toBe('expo_http_403 FORBIDDEN: Robot lacks access')
    expect(describeExpoRefusal(429, { errors: 'nope' }, FAKE)).toBe('expo_http_429')
  })
})
