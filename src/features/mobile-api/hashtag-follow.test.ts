import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { hashtagFromParam } from '@/features/hashtags/page-param'
import { createMobileHashtagFollow } from './hashtag-follow'

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' } as AwsVerifiedUser

function setup(options: { active?: boolean; following?: boolean; summary?: { tag: string; postCount: number; followerCount: number } | null } = {}) {
  const deps = {
    hashtagFromParam: vi.fn(hashtagFromParam),
    accountActive: vi.fn(async () => options.active ?? true),
    isFollowing: vi.fn(async () => options.following ?? false),
    follow: vi.fn(async () => true),
    unfollow: vi.fn(async () => true),
    summary: vi.fn(async () => (options.summary === undefined ? { tag: 'sire', postCount: 12, followerCount: 3 } : options.summary)),
  }
  return { deps, hashtagFollow: createMobileHashtagFollow(deps) }
}

const post = (body: unknown, raw?: string) => new Request('https://seanshore.example/api/mobile/v1/hashtags/sire/follow', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: raw ?? JSON.stringify(body),
})

describe('hashtag follow (G2)', () => {
  it('answers whether the member follows the tag, with the hashtag page’s counts', async () => {
    const { hashtagFollow, deps } = setup({ following: true })
    const response = await hashtagFollow.get(USER, '%23SIRE')
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ tag: 'sire', following: true, followers: 3, posts: 12 })
    expect(deps.isFollowing).toHaveBeenCalledWith(USER.id, 'sire')
    expect(deps.summary).toHaveBeenCalledWith('sire')
  })

  it('answers 0 followers and 0 posts for a valid tag nobody has used yet (the hashtag page shows it too)', async () => {
    const { hashtagFollow } = setup({ summary: null })
    expect(await (await hashtagFollow.get(USER, 'brandnew')).json()).toEqual({ tag: 'brandnew', following: false, followers: 0, posts: 0 })
  })

  it('treats a tag the database can’t hold as not found, with the app’s hashtag words', async () => {
    const { hashtagFollow, deps } = setup()
    for (const raw of ['', '%23', 'not a tag', 'a'.repeat(201)]) {
      const response = await hashtagFollow.get(USER, raw)
      expect(response.status).toBe(404)
      expect(await response.json()).toEqual({ error: { code: 'not_found', message: 'This hashtag isn’t available.' } })
    }
    expect((await hashtagFollow.set(USER, 'not a tag', post({ following: true }))).status).toBe(404)
    expect(deps.isFollowing).not.toHaveBeenCalled()
    expect(deps.follow).not.toHaveBeenCalled()
  })

  it('follows as the member after the website’s active-account check, and answers the new state', async () => {
    const { hashtagFollow, deps } = setup()
    deps.isFollowing.mockResolvedValue(true)
    deps.summary.mockResolvedValue({ tag: 'sire', postCount: 12, followerCount: 4 })
    const response = await hashtagFollow.set(USER, 'Sire', post({ following: true }))
    expect(await response.json()).toEqual({ tag: 'sire', following: true, followers: 4, posts: 12 })
    expect(deps.accountActive).toHaveBeenCalledWith(USER.id)
    expect(deps.follow).toHaveBeenCalledWith(USER.id, 'sire')
    expect(deps.unfollow).not.toHaveBeenCalled()
  })

  it('unfollows as the member', async () => {
    const { hashtagFollow, deps } = setup()
    expect(await (await hashtagFollow.set(USER, 'sire', post({ following: false }))).json()).toEqual({ tag: 'sire', following: false, followers: 3, posts: 12 })
    expect(deps.unfollow).toHaveBeenCalledWith(USER.id, 'sire')
    expect(deps.follow).not.toHaveBeenCalled()
  })

  it('refuses an account that isn’t active (403, never 401) with the website’s words', async () => {
    const { hashtagFollow, deps } = setup({ active: false })
    const response = await hashtagFollow.set(USER, 'sire', post({ following: true }))
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: { code: 'not_permitted', message: 'Your account cannot follow hashtags right now.' } })
    expect(deps.follow).not.toHaveBeenCalled()
  })

  it('takes only { following: boolean }', async () => {
    const { hashtagFollow, deps } = setup()
    for (const body of [{}, { following: 'yes' }, { following: true, tag: 'other' }, []]) {
      const response = await hashtagFollow.set(USER, 'sire', post(body))
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: { code: 'invalid_request', message: 'Send { following: true } or { following: false }.' } })
    }
    expect((await hashtagFollow.set(USER, 'sire', post(null, '{bad'))).status).toBe(400)
    expect(deps.follow).not.toHaveBeenCalled()
  })

  it('answers the website’s failure words when the change can’t be saved', async () => {
    const { hashtagFollow, deps } = setup()
    deps.follow.mockRejectedValue(new Error('db down'))
    const response = await hashtagFollow.set(USER, 'sire', post({ following: true }))
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: { code: 'server_error', message: 'We could not update this hashtag follow. Please try again.' } })
  })
})
