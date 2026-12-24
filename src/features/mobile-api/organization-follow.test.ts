import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { OrganizationWorkspace } from '@/features/organizations/workspace-repository'
import { createMobileOrganizationFollow } from './organization-follow'

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' } as AwsVerifiedUser
const COMPANY_ID = '00000000-0000-4000-8000-0000000000c1'
const workspace = (overrides: Partial<OrganizationWorkspace> = {}) => ({ id: COMPANY_ID, slug: 'placeholder-shipping', name: 'Placeholder Shipping', closure: null, ...overrides }) as OrganizationWorkspace

function setup(options: { workspace?: OrganizationWorkspace | null; active?: boolean } = {}) {
  const deps = {
    getBySlug: vi.fn(async () => (options.workspace === undefined ? workspace() : options.workspace)),
    accountActive: vi.fn(async () => options.active ?? true),
    getFollowState: vi.fn(async () => ({ followerCount: 42, following: true })),
    follow: vi.fn(async () => undefined),
    unfollow: vi.fn(async () => undefined),
  }
  return { deps, orgFollow: createMobileOrganizationFollow(deps) }
}

const post = (body: unknown, raw?: string) => new Request('https://seanshore.example/api/mobile/v1/organizations/placeholder-shipping/follow', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: raw ?? JSON.stringify(body),
})

describe('organisation follow', () => {
  it('answers whether the member follows the page, with its follower count', async () => {
    const { orgFollow, deps } = setup()
    const response = await orgFollow.get(USER, 'placeholder-shipping')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ following: true, followers: 42 })
    expect(deps.getBySlug).toHaveBeenCalledWith('placeholder-shipping')
    expect(deps.getFollowState).toHaveBeenCalledWith(COMPANY_ID, USER.id)
  })

  it('treats a missing or closed organisation as not found', async () => {
    expect((await setup({ workspace: null }).orgFollow.get(USER, 'gone')).status).toBe(404)
    expect((await setup({ workspace: workspace({ closure: { closedAt: '2026-12-01T00:00:00.000Z' } as never }) }).orgFollow.get(USER, 'x')).status).toBe(404)
    const long = setup()
    expect((await long.orgFollow.get(USER, 'a'.repeat(201))).status).toBe(404)
    expect(long.deps.getBySlug).not.toHaveBeenCalled()
  })

  it('follows as the member and answers the new state', async () => {
    const { orgFollow, deps } = setup()
    const response = await orgFollow.set(USER, 'placeholder-shipping', post({ following: true }))
    expect(await response.json()).toEqual({ following: true, followers: 42 })
    expect(deps.accountActive).toHaveBeenCalledWith(USER.id)
    expect(deps.follow).toHaveBeenCalledWith(USER.id, COMPANY_ID)
    expect(deps.unfollow).not.toHaveBeenCalled()
  })

  it('unfollows as the member, even a closed organisation (the website’s rule)', async () => {
    const { orgFollow, deps } = setup({ workspace: workspace({ closure: { closedAt: '2026-12-01T00:00:00.000Z' } as never }) })
    deps.getFollowState.mockResolvedValue({ followerCount: 41, following: false })
    expect(await (await orgFollow.set(USER, 'placeholder-shipping', post({ following: false }))).json()).toEqual({ following: false, followers: 41 })
    expect(deps.unfollow).toHaveBeenCalledWith(USER.id, COMPANY_ID)
    expect((await orgFollow.set(USER, 'placeholder-shipping', post({ following: true }))).status).toBe(404)
    expect(deps.follow).not.toHaveBeenCalled()
  })

  it('refuses an account that is not active (403, never 401), as the website does', async () => {
    const { orgFollow, deps } = setup({ active: false })
    const response = await orgFollow.set(USER, 'placeholder-shipping', post({ following: true }))
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: { code: 'not_permitted', message: 'Your account cannot update organization follows right now.' } })
    expect(deps.follow).not.toHaveBeenCalled()
  })

  it('refuses a bad body (400) before looking the organisation up', async () => {
    const { orgFollow, deps } = setup()
    for (const request of [post({ following: 'yes' }), post({ following: true, extra: 1 }), post(null, '{')]) {
      expect((await orgFollow.set(USER, 'placeholder-shipping', request)).status).toBe(400)
    }
    expect(deps.getBySlug).not.toHaveBeenCalled()
    expect(deps.follow).not.toHaveBeenCalled()
  })
})
