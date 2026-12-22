import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { ReactionDetailsPage } from '@/features/feed/types'
import { createMobileReactions, MOBILE_REACTORS_PAGE_SIZE } from './reactions'

const user = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub-1', email: 'member@example.com' } as AwsVerifiedUser
const POST_ID = '00000000-0000-4000-8000-0000000000a1'
const COMMENT_ID = '00000000-0000-4000-8000-0000000000c1'
const reactor = {
  id: '00000000-0000-4000-8000-000000000002', slug: 'placeholder.member', fullName: 'Placeholder Member',
  avatarPath: 'avatars/a.webp', avatarUrl: 'https://cdn.example/a.webp', headline: 'Second Officer', rank: 'Second Officer',
  currentCompany: 'Placeholder Shipping', reaction: 'respect' as const, reactedAt: '2026-12-20T10:00:00.000Z',
}
const page: ReactionDetailsPage = { reactors: [reactor], nextCursor: '2026-12-20T10:00:00.000Z|00000000-0000-4000-8000-000000000002' }

function setup(result: () => Promise<ReactionDetailsPage> = async () => page) {
  const reactionDetails = vi.fn(result)
  return { reactionDetails, reactions: createMobileReactions({ reactionDetails }) }
}

const get = (query = '') => new Request(`https://seanshore.example/api/mobile/v1/posts/${POST_ID}/reactions${query}`)

describe('GET /api/mobile/v1/posts/:id/reactions and /comments/:id/reactions', () => {
  it('lists reactors 30 at a time with only the listed fields, for the member behind the token', async () => {
    const { reactionDetails, reactions } = setup()
    const response = await reactions.post(user, POST_ID, get())
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({
      reactors: [{
        id: reactor.id, slug: reactor.slug, fullName: reactor.fullName, avatarUrl: reactor.avatarUrl, headline: reactor.headline,
        rank: reactor.rank, currentOrganization: 'Placeholder Shipping', reaction: 'respect', reactedAt: '2026-12-20T10:00:00.000Z',
      }],
      nextCursor: page.nextCursor,
    })
    expect(reactionDetails).toHaveBeenCalledWith(user.id, { targetType: 'post', targetId: POST_ID, limit: MOBILE_REACTORS_PAGE_SIZE })
    expect(MOBILE_REACTORS_PAGE_SIZE).toBe(30)
  })

  it('passes the reaction filter and the website’s cursor through, and reads comments the same way', async () => {
    const { reactionDetails, reactions } = setup()
    const cursor = encodeURIComponent(page.nextCursor!)
    expect((await reactions.post(user, POST_ID, get(`?reaction=like&cursor=${cursor}`))).status).toBe(200)
    expect(reactionDetails).toHaveBeenLastCalledWith(user.id, { targetType: 'post', targetId: POST_ID, reaction: 'like', cursor: page.nextCursor, limit: 30 })
    expect((await reactions.comment(user, COMMENT_ID, get())).status).toBe(200)
    expect(reactionDetails).toHaveBeenLastCalledWith(user.id, { targetType: 'comment', targetId: COMMENT_ID, limit: 30 })
  })

  it('turns a database time into an ISO instant', async () => {
    const { reactions } = setup(async () => ({ reactors: [{ ...reactor, reactedAt: new Date('2026-12-20T10:00:00Z') as unknown as string }], nextCursor: null }))
    const body = await (await reactions.post(user, POST_ID, get())).json()
    expect(body.reactors[0].reactedAt).toBe('2026-12-20T10:00:00.000Z')
    expect(body.nextCursor).toBeNull()
  })

  it('answers 404 for a malformed id or a post or comment the viewer can’t see, never 401', async () => {
    const { reactionDetails, reactions } = setup(async () => { throw new Error('feed_interaction_unavailable') })
    expect((await reactions.post(user, 'nope', get())).status).toBe(404)
    expect(reactionDetails).not.toHaveBeenCalled()
    const post = await reactions.post(user, POST_ID, get())
    expect(post.status).toBe(404)
    expect(await post.json()).toMatchObject({ error: { code: 'not_found', message: 'This post isn’t available.' } })
    expect(await (await reactions.comment(user, COMMENT_ID, get())).json()).toMatchObject({ error: { code: 'not_found', message: 'This comment isn’t available.' } })
  })

  it('answers 400 for an unknown reaction or a cursor the list did not give', async () => {
    const { reactionDetails, reactions } = setup(async () => { throw new Error('feed_reaction_cursor_invalid') })
    expect((await reactions.post(user, POST_ID, get('?reaction=celebrate'))).status).toBe(400)
    expect((await reactions.post(user, POST_ID, get(`?cursor=${'x'.repeat(201)}`))).status).toBe(400)
    expect(reactionDetails).not.toHaveBeenCalled()
    expect((await reactions.post(user, POST_ID, get('?cursor=garbage'))).status).toBe(400)
  })

  it('lets anything else reach the 500 path', async () => {
    const { reactions } = setup(async () => { throw new Error('connection reset') })
    await expect(reactions.post(user, POST_ID, get())).rejects.toThrow('connection reset')
  })
})
