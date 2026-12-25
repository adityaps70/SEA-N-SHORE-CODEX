import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { NetworkNotification } from '@/features/notifications/types'
import { createMobileNotifications, isMobileNotificationType, MOBILE_NOTIFICATION_TYPES, notificationTarget, toMobileNotification } from './notifications'
import { MOBILE_UNREAD_COUNT_SQL } from './production-notifications'

const member: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'member@example.org' }
const ORIGIN = 'https://seanshore.net'
const POST = '00000000-0000-4000-8000-0000000000a1'
const COMMENT = '00000000-0000-4000-8000-0000000000c1'
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

function notification(overrides: Partial<NetworkNotification> = {}): NetworkNotification {
  return {
    id: id(1), type: 'post_comment' as NetworkNotification['type'], createdAt: '2026-12-17T10:00:00.000Z', readAt: null,
    actor: { id: 'a', slug: 'anna.mate', fullName: 'Anna Mate', avatarUrl: 'https://cdn.example/a.webp' },
    message: 'Anna Mate commented on your post.', destination: `/posts/${POST}#comment-${COMMENT}`, postId: POST, commentId: COMMENT,
    postPreview: { postId: POST, mediaUrl: 'https://cdn.example/p.webp', mediaType: 'image', text: 'Sunrise on deck' }, postUnavailable: false,
    ...overrides,
  }
}

function setup(list: NetworkNotification[] = [notification()]) {
  const queries = { getNotifications: vi.fn(async () => list), getUnreadNotificationCount: vi.fn(async () => 3) }
  const deps = { queriesFor: vi.fn(() => queries), markRead: vi.fn(async () => 1), markAllRead: vi.fn(async () => undefined), deleteMany: vi.fn(async (_recipientId: string, ids: string[]) => ids.length), siteOrigin: () => ORIGIN }
  return { deps, queries, api: createMobileNotifications(deps) }
}

const post = (body: unknown) => new Request('https://seanshore.net/api/mobile/v1/notifications/read', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})

describe('notification targets', () => {
  it('opens posts (with the comment), profiles, organisations, requests and job alerts in the app', () => {
    expect(notificationTarget(notification(), ORIGIN)).toEqual({ kind: 'post', postId: POST, commentId: COMMENT })
    expect(notificationTarget(notification({ destination: `/posts/${POST}?photo=m1` }), ORIGIN)).toEqual({ kind: 'post', postId: POST, commentId: null })
    expect(notificationTarget(notification({ destination: '/people/anna.mate' }), ORIGIN)).toEqual({ kind: 'profile', slug: 'anna.mate' })
    expect(notificationTarget(notification({ destination: '/organizations/placeholder-shipping' }), ORIGIN)).toEqual({ kind: 'organization', slug: 'placeholder-shipping' })
    expect(notificationTarget(notification({ destination: '/network?tab=requests' }), ORIGIN)).toEqual({ kind: 'network' })
    expect(notificationTarget(notification({ destination: '/jobs/alerts' }), ORIGIN)).toEqual({ kind: 'jobs' })
  })

  it('sends what the app lacks to the website, and opens nothing for a post that is gone', () => {
    expect(notificationTarget(notification({ destination: '/organizations/x/manage' }), ORIGIN)).toEqual({ kind: 'web', url: 'https://seanshore.net/organizations/x/manage' })
    expect(notificationTarget(notification({ destination: '/learn/my-learning' }), ORIGIN)).toEqual({ kind: 'web', url: 'https://seanshore.net/learn/my-learning' })
    expect(notificationTarget(notification({ postUnavailable: true }), ORIGIN)).toEqual({ kind: 'none' })
  })
})

describe('GET /api/mobile/v1/notifications', () => {
  it('returns the website’s latest 50 with its words, previews and the unread count', async () => {
    const grouped = notification({ id: id(2), groupIds: [id(2), id(3)], readAt: '2026-12-17T11:00:00.000Z', important: true, postPreview: { postId: POST, mediaUrl: 'v', mediaType: 'video', text: 'Clip' } })
    const { api, queries } = setup([notification(), grouped])
    const body = await (await api.list(member)).json() as { notifications: unknown[]; unreadCount: number }
    expect(queries.getNotifications).toHaveBeenCalledWith(50)
    expect(body.unreadCount).toBe(3)
    expect(body.notifications).toEqual([
      {
        id: id(1), ids: [id(1)], type: 'post_comment', createdAt: '2026-12-17T10:00:00.000Z', read: false, important: false,
        actor: { slug: 'anna.mate', fullName: 'Anna Mate', avatarUrl: 'https://cdn.example/a.webp' },
        message: 'Anna Mate commented on your post.', preview: { text: 'Sunrise on deck', imageUrl: 'https://cdn.example/p.webp' },
        target: { kind: 'post', postId: POST, commentId: COMMENT },
      },
      expect.objectContaining({ id: id(2), ids: [id(2), id(3)], read: true, important: true, preview: { text: 'Clip', imageUrl: null } }),
    ])
  })

  it('shows no preview for a post that is gone', () => {
    expect(toMobileNotification(notification({ postUnavailable: true }), ORIGIN).preview).toBeNull()
  })
})

describe('what the app never shows (owner, 18 Dec 2026)', () => {
  it('leaves out Learn Studio, organisation management and plan notifications', async () => {
    const types = ['post_comment', 'learning_course_approved', 'learning_course_changes_requested', 'learning_submissions_to_grade',
      'organization_member_left', 'organization_review_decided', 'plan_trial_ending', 'some_future_admin_alert', 'job_alert_match']
    const { api } = setup(types.map((type, n) => notification({ id: id(n + 1), type: type as NetworkNotification['type'] })))
    const body = await (await api.list(member)).json() as { notifications: { type: string }[] }
    expect(body.notifications.map((item) => item.type)).toEqual(['post_comment', 'job_alert_match'])
  })

  it('is an allow-list, and the unread count covers only it', () => {
    expect(isMobileNotificationType('admin_report_received')).toBe(false)
    for (const type of ['plan_trial_ending', 'learning_course_approved', 'learning_submissions_to_grade', 'organization_review_decided', 'organization_member_left']) {
      expect(MOBILE_NOTIFICATION_TYPES).not.toContain(type)
    }
    expect(MOBILE_UNREAD_COUNT_SQL).toMatch(/notification_type::text = any\(\$2::text\[\]\)/)
    expect(MOBILE_UNREAD_COUNT_SQL).toMatch(/read_at is null/)
  })
})

describe('POST /api/mobile/v1/notifications/read', () => {
  it('marks the given ids (once each) or all, for this member only, and returns the new count', async () => {
    const { api, deps } = setup()
    expect(await (await api.markRead(member, post({ ids: [id(2), id(3), id(2)] }))).json()).toEqual({ unreadCount: 3 })
    expect(deps.markRead).toHaveBeenCalledWith(member.id, [id(2), id(3)])
    await api.markRead(member, post({ all: true }))
    expect(deps.markAllRead).toHaveBeenCalledWith(member.id)
  })

  it('refuses anything else', async () => {
    const { api, deps } = setup()
    for (const body of [{}, { ids: [] }, { ids: ['x'] }, { all: false }, { all: true, ids: [id(1)] }, { ids: Array.from({ length: 101 }, (_, n) => id(n)) }]) {
      expect((await api.markRead(member, post(body))).status).toBe(400)
    }
    expect(deps.markRead).not.toHaveBeenCalled()
    expect(deps.markAllRead).not.toHaveBeenCalled()
  })
})

describe('POST /api/mobile/v1/notifications/delete (H3)', () => {
  const remove = (body: unknown, raw?: string) => new Request('https://seanshore.net/api/mobile/v1/notifications/delete', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: raw ?? JSON.stringify(body),
  })

  it('deletes a grouped row’s ids (once each) for this member only, and returns how many and the new count', async () => {
    const { api, deps, queries } = setup()
    const response = await api.remove(member, remove({ ids: [id(2), id(3), id(2)] }))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ deleted: 2, unreadCount: 3 })
    expect(deps.deleteMany).toHaveBeenCalledWith(member.id, [id(2), id(3)])
    expect(queries.getUnreadNotificationCount).toHaveBeenCalled()
  })

  it('takes 50 ids at most, the website’s limit, and refuses anything else with its words', async () => {
    const { api, deps } = setup()
    expect((await api.remove(member, remove({ ids: Array.from({ length: 50 }, (_, n) => id(n + 1)) }))).status).toBe(200)
    deps.deleteMany.mockClear()
    for (const body of [{}, { ids: [] }, { ids: ['x'] }, { ids: [id(1)], all: true }, { all: true }, { ids: Array.from({ length: 51 }, (_, n) => id(n + 1)) }]) {
      const response = await api.remove(member, remove(body))
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: { code: 'invalid_request', message: 'Invalid notification.' } })
    }
    expect((await api.remove(member, remove(null, '{nope'))).status).toBe(400)
    expect(deps.deleteMany).not.toHaveBeenCalled()
  })

  it('answers 404 with the website’s words when some were already gone (or were never the member’s)', async () => {
    const { api, deps } = setup()
    deps.deleteMany.mockResolvedValueOnce(1)
    const response = await api.remove(member, remove({ ids: [id(2), id(3)] }))
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({
      error: { code: 'not_found', message: 'This notification is no longer available. Refresh the page to see your latest notifications.' },
    })
  })

  it('answers the website’s failure words (500, never 401) when the delete fails', async () => {
    const { api, deps } = setup()
    deps.deleteMany.mockRejectedValueOnce(new Error('db down'))
    const response = await api.remove(member, remove({ ids: [id(2)] }))
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: { code: 'server_error', message: 'We could not delete this notification. Please try again.' } })
  })
})

describe('GET /api/mobile/v1/notifications?filter= (batch 3: the website’s chips)', () => {
  const get = (query: string) => new Request(`https://seanshore.net/api/mobile/v1/notifications${query}`)
  const list = [
    notification({ id: id(1), type: 'post_comment' as NetworkNotification['type'] }),
    notification({ id: id(2), type: 'job_alert_match' as NetworkNotification['type'], destination: '/jobs/alerts' }),
    notification({ id: id(3), type: 'post_mention' as NetworkNotification['type'] }),
    notification({ id: id(4), type: 'photo_tag' as NetworkNotification['type'] }),
    notification({ id: id(5), type: 'learning_enrolled' as NetworkNotification['type'], actor: null, destination: '/learn/my-learning' }),
    notification({ id: id(6), type: 'connection_request' as NetworkNotification['type'], destination: '/network' }),
    notification({ id: id(7), type: 'organization_mention' as NetworkNotification['type'] }),
    notification({ id: id(8), type: 'comment_reaction' as NetworkNotification['type'] }),
    // A Learn Studio notification: the app never shows it, under any chip.
    notification({ id: id(9), type: 'learning_course_approved' as NetworkNotification['type'], actor: null, destination: '/learn/studio' }),
  ]
  const ids = async (query: string) => {
    const { api } = setup(list)
    const response = await api.list(member, get(query))
    const body = await response.json() as { notifications: Array<{ id: string }>; filter: string; unreadCount: number }
    return { ids: body.notifications.map((item) => item.id), filter: body.filter, unreadCount: body.unreadCount }
  }

  it('applies the website’s rule (features/notifications/filters.ts) to the same latest 50', async () => {
    expect(await ids('?filter=jobs')).toEqual({ ids: [id(2)], filter: 'jobs', unreadCount: 3 })
    expect((await ids('?filter=my_posts')).ids).toEqual([id(1), id(8)])
    expect((await ids('?filter=mentions')).ids).toEqual([id(3), id(4), id(7)])
    expect((await ids('?filter=learning')).ids).toEqual([id(5)])
  })

  it('shows everything the app allows with no filter or All, and connection news only there', async () => {
    const all = [id(1), id(2), id(3), id(4), id(5), id(6), id(7), id(8)]
    expect(await ids('')).toEqual({ ids: all, filter: 'all', unreadCount: 3 })
    expect((await ids('?filter=all')).ids).toEqual(all)
  })

  it('keeps the unread count whole, as the website’s header does, and asks for the same 50', async () => {
    const { api, queries } = setup(list)
    const body = await (await api.list(member, get('?filter=jobs'))).json() as { unreadCount: number }
    expect(body.unreadCount).toBe(3)
    expect(queries.getNotifications).toHaveBeenCalledWith(50)
  })

  it('refuses an unknown chip before reading anything', async () => {
    const { api, queries } = setup(list)
    for (const query of ['?filter=events', '?filter=', '?filter=JOBS']) {
      const response = await api.list(member, get(query))
      expect(response.status).toBe(400)
      expect((await response.json()).error.message).toBe('Choose All, Jobs, My posts, Mentions or Learning.')
    }
    expect(queries.getNotifications).not.toHaveBeenCalled()
  })
})
