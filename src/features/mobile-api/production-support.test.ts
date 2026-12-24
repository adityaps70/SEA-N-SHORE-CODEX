import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Batch 7: support requests and guides work for the member behind the bearer token alone (every cookie read throws here). */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') })
  return {
    AwsAuthenticationRequiredError,
    noCookie,
    verifyMobileRequest: vi.fn(),
    loadSupportViewer: vi.fn(async (profileId: string) => ({ profileId, name: 'A. Member', email: 'member@example.com' })),
    listTicketsForMember: vi.fn(async () => []),
    getTicketForMember: vi.fn(async () => null),
    createTicket: vi.fn(async () => ({ ok: true, ticketId: '1a2b3c4d-1111-4111-8111-111111111111' })),
    replyAsMember: vi.fn(async () => ({ ok: true })),
    listPublished: vi.fn(async () => []),
    getPublishedBySlug: vi.fn(async () => null),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/support/viewer', () => ({ loadSupportViewer: mocks.loadSupportViewer, getSupportViewer: mocks.noCookie }))
vi.mock('@/features/support/repository', () => ({
  supportRepository: { listTicketsForMember: mocks.listTicketsForMember, getTicketForMember: mocks.getTicketForMember, createTicket: mocks.createTicket, replyAsMember: mocks.replyAsMember },
}))
vi.mock('@/features/guides/repository', () => ({
  guidesRepository: { listPublished: mocks.listPublished, getPublishedBySlug: mocks.getPublishedBySlug, liveRelatedJobs: vi.fn(async () => []), publicRelatedCourses: vi.fn(async () => []) },
}))
vi.mock('@/features/guides/guide-cover', () => ({ guideCoverSrc: vi.fn(async () => null) }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

const USER = { id: '00000000-0000-4000-8000-0000000000a1', cognitoSub: 'sub-1', email: 'member@example.com' }
const TICKET = '22222222-2222-4222-8222-222222222222'
type Module = Record<string, (request: Request, params: unknown) => Promise<Response>>
const BASE = '@/app/api/mobile/v1'
const request = (method = 'GET', body?: unknown) => new Request('https://seanshore.example/api/mobile/v1/support', {
  method, headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
})

describe('production support and guides (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
  })

  it('opens the form, lists, reads, sends and replies for the member behind the bearer token', async () => {
    const support = await import(`${BASE}/support/route`) as Module
    expect((await support.GET!(request(), undefined)).status).toBe(200)
    expect(mocks.loadSupportViewer).toHaveBeenCalledWith(USER.id, USER.email)
    expect((await support.POST!(request('POST', { action: 'create', topic: 'technical', message: 'The app does not open my course.' }), undefined)).status).toBe(201)
    expect(mocks.createTicket).toHaveBeenCalledWith(expect.objectContaining({ senderProfileId: USER.id, topic: 'technical' }))
    expect((await support.POST!(request('POST', { action: 'reply', requestId: TICKET, message: 'Still broken.' }), undefined)).status).toBe(200)
    expect(mocks.replyAsMember).toHaveBeenCalledWith(USER.id, TICKET, 'Still broken.')
    const list = await import(`${BASE}/support/requests/route`) as Module
    expect((await list.GET!(request(), undefined)).status).toBe(200)
    expect(mocks.listTicketsForMember).toHaveBeenCalledWith(USER.id)
    const one = await import(`${BASE}/support/requests/[id]/route`) as Module
    expect((await one.GET!(request(), { params: Promise.resolve({ id: TICKET }) })).status).toBe(404)
    expect(mocks.getTicketForMember).toHaveBeenCalledWith(USER.id, TICKET)
    const guides = await import(`${BASE}/guides/route`) as Module
    expect((await guides.GET!(request(), undefined)).status).toBe(200)
    const guide = await import(`${BASE}/guides/[slug]/route`) as Module
    expect((await guide.GET!(request(), { params: Promise.resolve({ slug: 'ballast' }) })).status).toBe(404)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })
})
