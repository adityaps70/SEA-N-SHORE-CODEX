import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 22 Dec hotfix: GET /api/mobile/v1/notifications refused every valid app sign-in whose list had an actor, because the
 * actors' profiles were read through the website's cookie session. The production wiring must read them for the
 * member behind the bearer token, and POST /notifications/read must never need a cookie either.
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
    deleteMany: vi.fn(async (_recipientId: string, ids: string[]) => ids.length),
    query: vi.fn(async () => [{ unread_count: '1' }]),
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
  deleteNotificationsInAurora: mocks.deleteMany,
}))
vi.mock('@/lib/db/client', () => ({ query: mocks.query }))
vi.mock('@/features/ranking/switches', () => ({ isRankingEnabled: vi.fn(async () => false) }))
vi.mock('@/lib/site-url', () => ({ siteOrigin: () => 'https://seanshore.example' }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const ACTOR = '22222222-2222-4222-8222-222222222222'
const row = {
  id: '33333333-3333-4333-8333-333333333333',
  actor_id: ACTOR,
  notification_type: 'new_follower',
  post_id: null,
  comment_id: null,
  reaction_type: null,
  created_at: '2026-12-22T00:14:00.000Z',
  read_at: null,
}

describe('production app notifications (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.profileQueriesFor.mockImplementation(() => ({ getAwsPublicProfilesByIds: mocks.bearerProfiles }))
    mocks.listRecent.mockResolvedValue([row])
  })

  it('lists notifications with an actor, reading the actor for the member behind the bearer token', async () => {
    const { mobileNotifications } = await import('./production-notifications')
    const response = await mobileNotifications.list(USER)
    expect(response.status).toBe(200)
    expect(mocks.listRecent).toHaveBeenCalledWith(USER.id, expect.any(Number))
    expect(mocks.profileQueriesFor).toHaveBeenCalledWith(USER)
    expect(mocks.bearerProfiles).toHaveBeenCalledWith([ACTOR])
    expect(mocks.cookieProfiles).not.toHaveBeenCalled()
    expect((await response.json()).unreadCount).toBe(1)
  })

  it('marks notifications read without a cookie session (POST /notifications/read)', async () => {
    const { mobileNotifications } = await import('./production-notifications')
    const read = (body: unknown) => new Request('https://seanshore.example/api/mobile/v1/notifications/read', {
      method: 'POST',
      headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const some = await mobileNotifications.markRead(USER, read({ ids: [row.id] }))
    expect(some.status).toBe(200)
    expect(mocks.markReadMany).toHaveBeenCalledWith(USER.id, [row.id])
    const all = await mobileNotifications.markRead(USER, read({ all: true }))
    expect(all.status).toBe(200)
    expect(mocks.markAllRead).toHaveBeenCalledWith(USER.id)
    expect(mocks.cookieProfiles).not.toHaveBeenCalled()
  })

  it('deletes notifications without a cookie session (POST /notifications/delete, H3)', async () => {
    const { mobileNotifications } = await import('./production-notifications')
    const response = await mobileNotifications.remove(USER, new Request('https://seanshore.example/api/mobile/v1/notifications/delete', {
      method: 'POST',
      headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [row.id] }),
    }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ deleted: 1, unreadCount: 1 })
    expect(mocks.deleteMany).toHaveBeenCalledWith(USER.id, [row.id])
    expect(mocks.cookieProfiles).not.toHaveBeenCalled()
  })
})
