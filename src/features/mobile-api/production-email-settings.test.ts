import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Batch 7: email settings work for the member behind the bearer token alone (every cookie-bound read throws here). */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') })
  return {
    AwsAuthenticationRequiredError,
    noCookie,
    verifyMobileRequest: vi.fn(),
    activityGet: vi.fn(async () => ({ messages: true, connection_requests: true, comments: true, mentions: true })),
    activitySet: vi.fn(async () => true),
    topics: vi.fn(async () => ({ job_alerts: true, weekly_digest: true })),
    topicSet: vi.fn(async () => undefined),
    learningGet: vi.fn(async () => true),
    learningSet: vi.fn(async () => undefined),
    zoneGet: vi.fn(async () => ({ source: 'auto', timeZone: null })),
    zoneSave: vi.fn(async () => undefined),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/notification-emails/preferences', () => ({ createNotificationEmailPreferences: () => ({ get: mocks.activityGet, set: mocks.activitySet }) }))
vi.mock('@/features/ranking/ranking-email-sending', () => ({ createRankingEmailPreferences: () => ({ topics: mocks.topics, set: mocks.topicSet }) }))
vi.mock('@/features/learning/learning-email-sending', () => ({ createLearningEmailPreferences: () => ({ learningEmailsEnabled: mocks.learningGet, setLearningEmails: mocks.learningSet }) }))
vi.mock('@/features/learning/sessions/member-time-zone', () => ({ memberTimeZoneRepository: { get: mocks.zoneGet, save: mocks.zoneSave } }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

const USER = { id: '00000000-0000-4000-8000-0000000000a1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Module = Record<string, (request: Request, params: unknown) => Promise<Response>>
const request = (method = 'GET', body?: unknown) => new Request('https://seanshore.example/api/mobile/v1/settings/notifications', {
  method, headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
})

describe('production email settings (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
  })

  it('reads and saves for the member behind the bearer token', async () => {
    const route = await import('@/app/api/mobile/v1/settings/notifications/route') as unknown as Module
    expect((await route.GET!(request(), undefined)).status).toBe(200)
    expect(mocks.activityGet).toHaveBeenCalledWith(USER.id)
    expect(mocks.zoneGet).toHaveBeenCalledWith(USER.id)
    expect((await route.POST!(request('POST', { setting: 'mentions', enabled: false }), undefined)).status).toBe(200)
    expect(mocks.activitySet).toHaveBeenCalledWith(USER.id, 'mentions', false)
    expect((await route.POST!(request('POST', { setting: 'learning', enabled: true }), undefined)).status).toBe(200)
    expect(mocks.learningSet).toHaveBeenCalledWith(USER.id, true)
    expect((await route.POST!(request('POST', { setting: 'time_zone', source: 'manual', timeZone: 'Asia/Kolkata' }), undefined)).status).toBe(200)
    expect(mocks.zoneSave).toHaveBeenCalledWith(USER.id, { source: 'manual', timeZone: 'Asia/Kolkata' })
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })
})
