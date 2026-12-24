import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Batch 2: Settings › Privacy in the app reads and saves for the member behind the bearer token. Every route must
 * work while the website's cookie read (requireAwsUser) throws; the website's own rules (the persona check for
 * "open to work", the allowed choices) run unchanged.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  return {
    AwsAuthenticationRequiredError,
    requireAwsUser: vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') }),
    cookieOwnProfile: vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') }),
    bearerOwnProfile: vi.fn(async () => ({ persona: 'seafarer' })),
    query: vi.fn<(text: string, values?: readonly unknown[]) => Promise<Array<Record<string, unknown>>>>(async () => []),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.requireAwsUser,
  getAwsVerifiedUser: mocks.requireAwsUser,
}))
vi.mock('@/features/profiles/aws-queries', () => ({
  getAwsOwnProfile: mocks.cookieOwnProfile,
  getAwsOwnProfileFor: mocks.bearerOwnProfile,
}))
vi.mock('@/lib/db/client', () => ({ query: mocks.query }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const post = (body: unknown) => new Request('https://seanshore.example/api/mobile/v1/settings/privacy', {
  method: 'POST',
  headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

describe('production app privacy settings (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.query.mockResolvedValue([])
  })

  it('reads the settings for the bearer member', async () => {
    mocks.query.mockImplementation(async (text) => text.includes('message_permission')
      ? [{ message_permission: 'nobody', connections_visibility: 'only_me' }]
      : [{ show_in_people_suggestions: false, open_to_recruiters: true, allow_search_indexing: true }])
    const { mobilePrivacy } = await import('./production-privacy')
    const response = await mobilePrivacy.get(USER)
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.preferences).toEqual({ showInPeopleSuggestions: false, openToRecruiters: true, allowSearchIndexing: true })
    expect(body.choices).toEqual({ messagePermission: 'nobody', connectionsVisibility: 'only_me' })
    expect(body.offerOpenToWork).toBe(true)
    expect(mocks.bearerOwnProfile).toHaveBeenCalledWith(USER)
    expect(mocks.query.mock.calls.every(([, values]) => values?.[0] === USER.id)).toBe(true)
    expect(mocks.cookieOwnProfile).not.toHaveBeenCalled()
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })

  it('saves a switch for the bearer member', async () => {
    const { mobilePrivacy } = await import('./production-privacy')
    const response = await mobilePrivacy.change(USER, post({ key: 'showInPeopleSuggestions', value: false }))
    expect(response.status).toBe(200)
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('show_in_people_suggestions'), [USER.id, false])
    // Switching suggestions off leaves everyone's precomputed lists at once, as on the website.
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('delete from public.people_suggestions'), [USER.id])
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })

  it('refuses open to work for a persona the website does not offer it to (403, not 401)', async () => {
    mocks.query.mockImplementation(async (text) => text.includes('select persona') ? [{ persona: 'maritime_enthusiast' }] : [])
    const { mobilePrivacy } = await import('./production-privacy')
    const response = await mobilePrivacy.change(USER, post({ key: 'openToRecruiters', value: true }))
    expect(response.status).toBe(403)
    expect(mocks.query).not.toHaveBeenCalledWith(expect.stringContaining('open_to_recruiters'), expect.anything())
  })

  it('saves a choice for the bearer member', async () => {
    const { mobilePrivacy } = await import('./production-privacy')
    const response = await mobilePrivacy.change(USER, post({ key: 'connectionsVisibility', value: 'everyone' }))
    expect(response.status).toBe(200)
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('connections_visibility'), [USER.id, 'everyone'])
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })
})
