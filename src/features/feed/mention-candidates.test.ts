import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ searchMentionableOrganizations: vi.fn() }))
vi.mock('@/features/organizations/mention-search-repository', () => ({
  organizationMentionSearchRepository: { searchMentionableOrganizations: mocks.searchMentionableOrganizations },
}))

import { searchMentionCandidatesWith } from './mention-candidates'

const member = { id: 'p1', slug: 'placeholder-member', fullName: 'Placeholder Member', avatarUrl: null, headline: 'Master Mariner', rank: 'Captain', currentCompany: 'Placeholder Lines' }

/** The website's mention search (moved from mention-actions.ts), with the people search of whoever is signed in. */
describe('searchMentionCandidatesWith', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.searchMentionableOrganizations.mockResolvedValue([])
  })

  it('searches people with the search it is given, at most 8, with the website’s 80-character limit', async () => {
    const networkProfiles = vi.fn(async () => Array.from({ length: 10 }, (_, n) => ({ ...member, id: `p${n}` })))
    const candidates = await searchMentionCandidatesWith(networkProfiles, `  ${'a'.repeat(100)}  `)
    expect(candidates).toHaveLength(8)
    expect(candidates[0]).toEqual({ kind: 'member', ...member, id: 'p0' })
    expect(networkProfiles).toHaveBeenCalledWith(8, 'a'.repeat(80))
    expect(mocks.searchMentionableOrganizations).toHaveBeenCalledWith('a'.repeat(80), 5)
  })

  it('keeps the organizations when the people search fails', async () => {
    mocks.searchMentionableOrganizations.mockResolvedValue([{ id: 'o1', slug: 'harbour', name: 'Harbour Co', logoUrl: null, subtitle: null, verified: true }])
    const candidates = await searchMentionCandidatesWith(async () => { throw new Error('down') }, 'har')
    expect(candidates).toEqual([{ kind: 'organization', id: 'o1', slug: 'harbour', name: 'Harbour Co', logoUrl: null, subtitle: null }])
  })
})
