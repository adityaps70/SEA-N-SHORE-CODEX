import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * POST /api/mobile/v1/feed/mode, production wiring: the choice is saved for the member behind the bearer token with the
 * website's own store (features/feed/preferences.ts, the same SQL its setFeedMode action runs), never through the
 * website's cookie session (the 22 Dec sign-out bug).
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  return {
    AwsAuthenticationRequiredError,
    requireAwsUser: vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') }),
    query: vi.fn(async () => []),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.requireAwsUser,
}))
vi.mock('@/lib/db/client', () => ({ query: mocks.query }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const request = (body: unknown) => new Request('https://seanshore.example/api/mobile/v1/feed/mode', {
  method: 'POST',
  headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

describe('production app feed mode (bearer sign-in, no cookie session)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('saves the choice in member_preferences for the bearer member', async () => {
    const { mobileFeedMode } = await import('./production-feed-mode')
    const response = await mobileFeedMode.setMode(USER, request({ mode: 'recent' }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ mode: 'recent' })
    expect(mocks.query).toHaveBeenCalledTimes(1)
    const [sql, values] = mocks.query.mock.calls[0] as unknown as [string, unknown[]]
    expect(sql).toMatch(/insert into public\.member_preferences \(profile_id, feed_mode, updated_at\)/)
    expect(sql).toMatch(/on conflict \(profile_id\) do update set feed_mode = excluded\.feed_mode/)
    expect(values).toEqual([USER.id, 'recent'])
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })
})
