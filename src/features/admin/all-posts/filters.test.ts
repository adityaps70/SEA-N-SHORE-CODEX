import { describe, expect, it } from 'vitest'
import {
  allPostsHref,
  decodeAllPostsCursor,
  EMPTY_ALL_POSTS_FILTERS,
  encodeAllPostsCursor,
  hasAllPostsFilters,
  parseAllPostsSearchParams,
} from './filters'

const groupId = '11111111-1111-4111-8111-111111111111'
const postId = '22222222-2222-4222-8222-222222222222'

describe('Admin › All posts filters in the address', () => {
  it('reads every filter', () => {
    expect(parseAllPostsSearchParams({
      from: '2026-12-01',
      to: '2026-12-15',
      type: 'poll',
      in: 'community',
      place: `community:${groupId}`,
      country: 'ph',
      contact: '1',
      media: '1',
      reported: 'no',
      after: `2026-12-07T08:00:00.123456Z_${postId}`,
    })).toEqual({
      filters: {
        from: '2026-12-01',
        to: '2026-12-15',
        postType: 'poll',
        postedIn: 'community',
        groupId,
        companyId: null,
        country: 'PH',
        hasContact: true,
        hasMedia: true,
        reported: 'no',
      },
      cursor: { createdAt: '2026-12-07T08:00:00.123456Z', id: postId },
    })
  })

  it('ignores anything invalid instead of failing', () => {
    expect(parseAllPostsSearchParams({
      from: '2026-02-30',
      to: 'yesterday',
      type: 'article',
      in: 'everywhere',
      place: 'community:not-an-id',
      country: 'ZZ',
      contact: 'yes',
      media: 'true',
      reported: 'maybe',
      after: `2026-12-07_${postId}`,
    })).toEqual({ filters: EMPTY_ALL_POSTS_FILTERS, cursor: null })
    expect(parseAllPostsSearchParams({ place: `group:${groupId}` }).filters.groupId).toBeNull()
    expect(parseAllPostsSearchParams({ type: ['repost', 'poll'] }).filters.postType).toBe('repost')
  })

  it('reads an organization from the same picker', () => {
    expect(parseAllPostsSearchParams({ place: `organization:${groupId}` }).filters).toMatchObject({ groupId: null, companyId: groupId })
  })

  it('writes the same address back, with the cursor for the next page', () => {
    const { filters, cursor } = parseAllPostsSearchParams({ from: '2026-12-01', place: `organization:${groupId}`, contact: '1', media: '1', reported: 'yes' })
    expect(cursor).toBeNull()
    expect(allPostsHref(filters)).toBe(`/admin/posts?from=2026-12-01&place=organization%3A${groupId}&contact=1&media=1&reported=yes`)
    const next = { createdAt: '2026-12-07T08:00:00.123456Z', id: postId }
    const href = allPostsHref(filters, next)
    const params = Object.fromEntries(new URL(href, 'https://placeholder.example').searchParams)
    expect(parseAllPostsSearchParams(params)).toEqual({ filters, cursor: next })
    expect(allPostsHref(EMPTY_ALL_POSTS_FILTERS)).toBe('/admin/posts')
  })

  it('knows when any filter is on', () => {
    expect(hasAllPostsFilters(EMPTY_ALL_POSTS_FILTERS)).toBe(false)
    expect(hasAllPostsFilters({ ...EMPTY_ALL_POSTS_FILTERS, hasContact: true })).toBe(true)
    expect(hasAllPostsFilters({ ...EMPTY_ALL_POSTS_FILTERS, hasMedia: true })).toBe(true)
  })

  it('round-trips a cursor and rejects malformed ones', () => {
    const cursor = { createdAt: '2026-12-07T08:00:00Z', id: postId }
    expect(decodeAllPostsCursor(encodeAllPostsCursor(cursor))).toEqual(cursor)
    expect(decodeAllPostsCursor('')).toBeNull()
    expect(decodeAllPostsCursor(postId)).toBeNull()
    expect(decodeAllPostsCursor(`2026-12-07T08:00:00Z_not-a-uuid`)).toBeNull()
    expect(decodeAllPostsCursor(`now()_${postId}`)).toBeNull()
  })
})
