import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Events (batch 4), production wiring: every route works for the member behind the bearer token with no website
 * cookie session (requireAwsUser throws here as it would for an app request). The website's real event repository and
 * "For you" code run against a fake database.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  return {
    AwsAuthenticationRequiredError,
    requireAwsUser: vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') }),
    userCan: vi.fn(async () => true),
    isRankingEnabled: vi.fn(async () => true),
    query: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown[]>>(async () => []),
    transactionQuery: vi.fn(),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.requireAwsUser,
  getAwsVerifiedUser: mocks.requireAwsUser,
}))
vi.mock('@/features/access/server', () => ({ userCan: mocks.userCan }))
vi.mock('@/lib/db/client', () => ({
  query: mocks.query,
  withTransaction: vi.fn(async (fn: (client: unknown) => unknown) => fn({ query: mocks.transactionQuery })),
}))
vi.mock('@/features/ranking/switches', () => ({ isRankingEnabled: mocks.isRankingEnabled }))
vi.mock('@/features/jobs/repository', () => ({ jobsRepository: { getCandidateProfile: vi.fn(async () => null) } }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const EVENT_ID = '22222222-2222-4222-8222-222222222222'
const get = (path: string) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { headers: { authorization: 'Bearer t' } })
const sqlCalls = () => mocks.query.mock.calls.map((call) => call as unknown as [string, unknown[]])
/** A paid event row as the website's event query returns it (only the fields the event mapper reads). */
const paidEventRow = (format: 'in_person' | 'online') => ({
  id: EVENT_ID, host_user_id: 'someone-else', host_name: 'Placeholder Host', host_slug: 'placeholder.host', title: 'Paid event',
  summary: null, description: null, category: 'technical', event_type: 'webinar', format, status: 'published',
  start_at: '2099-01-01T10:00:00Z', end_at: '2099-01-01T11:00:00Z', timezone: 'Asia/Kolkata', meeting_url: null,
  capacity: null, registration_mode: 'open', registration_closes_at: null, is_paid: true, price_minor: 49900, currency: 'INR',
  attendee_count: 0, viewer_is_attending: false, viewer_has_paid: false, viewer_is_host: false, registration_open: true,
  is_past: false, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
})

describe('production app events (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.query.mockResolvedValue([])
  })

  it('lists upcoming, past, For you and my events for the bearer member', async () => {
    const { mobileEvents } = await import('./production-events')
    for (const path of ['events', 'events?view=past', 'events?view=for-you']) {
      const response = await mobileEvents.list(USER, get(path))
      expect(response.status, path).toBe(200)
    }
    expect((await mobileEvents.mine(USER)).status).toBe(200)
    expect(mocks.isRankingEnabled).toHaveBeenCalledWith('suggestions', USER.id)
    expect(sqlCalls().length).toBeGreaterThanOrEqual(5)
    for (const [, values] of sqlCalls()) expect(values[0]).toBe(USER.id)
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })

  it('answers 404 for an event the member can’t see', async () => {
    const { mobileEvents } = await import('./production-events')
    const response = await mobileEvents.detail(USER, EVENT_ID)
    expect(response.status).toBe(404)
    expect(sqlCalls()[0]![1]).toEqual([USER.id, EVENT_ID])
  })

  it('checks the attend capability for the bearer member and sends a paid in-person event to the website', async () => {
    mocks.transactionQuery.mockResolvedValueOnce({ rows: [{ id: EVENT_ID, host_user_id: 'someone-else', status: 'published', end_at: '2099-01-01T00:00:00Z', capacity: null, registration_mode: 'open', registration_closes_at: null, is_paid: true, plan_visible: true }] })
    mocks.query.mockResolvedValueOnce([paidEventRow('in_person')])
    const { mobileEvents } = await import('./production-events')
    const response = await mobileEvents.attend(USER, EVENT_ID)
    expect(mocks.userCan).toHaveBeenCalledWith(USER.id, 'event.attend')
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: 'payment_required', webUrl: expect.stringMatching(new RegExp(`/events/${EVENT_ID}$`)) } })
    expect(mocks.transactionQuery).toHaveBeenCalledTimes(1)
    expect(sqlCalls()[0]![1]).toEqual([USER.id, EVENT_ID])
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })

  it('answers a paid online event with 409 conflict and no link to the website', async () => {
    mocks.transactionQuery.mockResolvedValueOnce({ rows: [{ id: EVENT_ID, host_user_id: 'someone-else', status: 'published', end_at: '2099-01-01T00:00:00Z', capacity: null, registration_mode: 'open', registration_closes_at: null, is_paid: true, plan_visible: true }] })
    mocks.query.mockResolvedValueOnce([paidEventRow('online')])
    const { mobileEvents } = await import('./production-events')
    const response = await mobileEvents.attend(USER, EVENT_ID)
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: { code: 'conflict', message: 'Tickets for this event aren\'t available in the app.' } })
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })

  it('keeps a paid seat: the website’s withdraw deletes only unpaid seats', async () => {
    mocks.query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ '?column?': 1 }])
    const { mobileEvents } = await import('./production-events')
    const response = await mobileEvents.withdraw(USER, EVENT_ID)
    expect(response.status).toBe(409)
    const [deleteSql, deleteValues] = sqlCalls()[0]!
    expect(deleteSql).toMatch(/delete from public\.event_attendees where event_id=\$1::uuid and user_id=\$2::uuid and payment_order_id is null/)
    expect(deleteValues).toEqual([EVENT_ID, USER.id])
  })
})
