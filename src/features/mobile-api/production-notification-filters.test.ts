import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Batch 3 (notification filters): GET /api/mobile/v1/notifications?filter= through the real route and the production
 * wiring, for a member signed in with a bearer token and no website cookie session. The website's cookie-bound reads
 * throw here, as they would for an app request (the 22 Dec sign-out bug).
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  return {
    AwsAuthenticationRequiredError,
    // The website's cookie-bound read: an app request has no cookie session, so it always throws here.
    cookieProfiles: vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') }),
    bearerProfiles: vi.fn<(ids: string[]) => Promise<unknown[]>>(async () => []),
    profileQueriesFor: vi.fn(),
    listRecent: vi.fn(),
    markReadMany: vi.fn(async () => 1),
    markAllRead: vi.fn(async () => undefined),
    query: vi.fn(async () => [{ unread_count: '1' }]),
    verifyMobileRequest: vi.fn(),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: vi.fn(async () => { throw new mocks.AwsAuthenticationRequiredError('no cookie session') }),
}))
vi.mock('@/features/profiles/aws-queries', () => ({
  getAwsPublicProfilesByIds: mocks.cookieProfiles,
  profileQueriesFor: mocks.profileQueriesFor,
}))
vi.mock('@/features/notifications/repository', () => ({
  createNotificationRepository: () => ({ listRecent: mocks.listRecent, countUnread: vi.fn(async () => 0) }),
  markNotificationsReadInAurora: mocks.markReadMany,
  markAllNotificationsReadInAurora: mocks.markAllRead,
  deleteNotificationsInAurora: vi.fn(async () => 0),
}))
vi.mock('@/lib/db/client', () => ({ query: mocks.query }))
vi.mock('@/features/ranking/switches', () => ({ isRankingEnabled: vi.fn(async () => false) }))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/lib/site-url', () => ({ siteOrigin: () => 'https://seanshore.example' }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const ACTOR = '22222222-2222-4222-8222-222222222222'
const followerRow = {
  id: '33333333-3333-4333-8333-333333333333',
  actor_id: ACTOR,
  notification_type: 'new_follower',
  post_id: null,
  comment_id: null,
  reaction_type: null,
  created_at: '2026-12-22T00:14:00.000Z',
  read_at: null,
}

const jobRow = { ...followerRow, id: '44444444-4444-4444-8444-444444444444', actor_id: null, notification_type: 'job_alert_match' }
type Route = (request: Request, context: unknown) => Promise<Response>
const get = (query: string) => new Request(`https://seanshore.example/api/mobile/v1/notifications${query}`, { headers: { authorization: 'Bearer t' } })

describe('production notification filters (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    mocks.profileQueriesFor.mockImplementation(() => ({ getAwsPublicProfilesByIds: mocks.bearerProfiles }))
    mocks.listRecent.mockResolvedValue([followerRow, jobRow])
  })

  it('GET /notifications?filter=jobs shows the member’s job alert news only, read for the bearer member', async () => {
    const { GET } = await import('@/app/api/mobile/v1/notifications/route') as unknown as { GET: Route }
    const response = await GET(get('?filter=jobs'), undefined)
    expect(response.status).toBe(200)
    const body = await response.json() as { notifications: Array<{ id: string; type: string }>; filter: string; unreadCount: number }
    expect(body.filter).toBe('jobs')
    expect(body.notifications.map((item) => item.type)).toEqual(['job_alert_match'])
    expect(body.unreadCount).toBe(1)
    expect(mocks.listRecent).toHaveBeenCalledWith(USER.id, 50)
    expect(mocks.cookieProfiles).not.toHaveBeenCalled()
  })

  it('GET /notifications with no filter still shows both, as before', async () => {
    const { GET } = await import('@/app/api/mobile/v1/notifications/route') as unknown as { GET: Route }
    const body = await (await GET(get(''), undefined)).json() as { notifications: Array<{ type: string }>; filter: string }
    expect(body.filter).toBe('all')
    expect(body.notifications.map((item) => item.type).sort()).toEqual(['job_alert_match', 'new_follower'])
    expect(mocks.cookieProfiles).not.toHaveBeenCalled()
  })

  it('answers an unknown chip with 400, never 401', async () => {
    const { GET } = await import('@/app/api/mobile/v1/notifications/route') as unknown as { GET: Route }
    expect((await GET(get('?filter=payments'), undefined)).status).toBe(400)
    expect(mocks.listRecent).not.toHaveBeenCalled()
  })
})
